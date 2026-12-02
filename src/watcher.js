'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getAdapter } = require('./adapters');
const base = require('./adapters/base');
const { runFfmpeg, parseSilenceLine } = require('./recorder');

/** Watch-links mode: an explicit list of meeting links the USER added. Every
 * WATCH_INTERVAL_MINUTES the watcher probes each armed link; when a meeting is
 * active (people present, audio playing) it starts a normal recording job.
 * After that job ends the link re-arms after a cooldown so one meeting is
 * never recorded twice back-to-back. */

function loadWatchStore(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(data.watchLinks)) return data.watchLinks;
  } catch { /* missing or invalid file starts empty */ }
  return [];
}

function saveWatchStore(file, watchLinks) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ watchLinks }, null, 2));
  fs.renameSync(tmp, file);
}

function makeWatchEntry({ meeting_url, platform, webhook_url, bot_name, bot_email, language }, now = new Date()) {
  return {
    id: crypto.randomBytes(4).toString('hex'),
    meeting_url,
    platform,
    webhook_url: webhook_url || '',
    bot_name: bot_name || '',
    bot_email: bot_email || '',
    language: language || 'auto',
    state: 'armed', // armed | triggered
    addedAt: now.toISOString(),
    jobId: null,
    nextCheckAt: now.toISOString(),
  };
}

/** Pure decision: should this entry be probed right now? */
function isDue(entry, now = Date.now()) {
  if (entry.state !== 'armed') return false;
  return Date.parse(entry.nextCheckAt) <= now;
}

/** Probe one link with a real browser + audio sink: is a meeting active?
 * Active = people visible in the room (or in-call UI present) AND sound on
 * the audio sink within the probe window. */
async function probeLink(entry, config) {
  const adapter = getAdapter(entry.platform);
  const session = await base.launchBrowser(config);
  try {
    const { page } = session;
    await page.goto(entry.meeting_url.startsWith('http') ? entry.meeting_url : `https://join.freeconferencecall.com/${entry.meeting_url}`,
      { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);

    let people = false;
    const count = await adapter.participantCount(session).catch(() => null);
    if (count !== null) people = count > 1;
    else people = await adapter.isInMeeting(session).catch(() => false);

    const audioActive = await probeAudioActivity(
      `${config.audioSink}.monitor`, config.watchAudioProbeSeconds,
      { bin: config.ffmpegBin, thresholdDb: config.silenceThresholdDb },
    );
    return { active: people && audioActive, people, audioActive };
  } finally {
    await session.browser.close().catch(() => {});
  }
}

/** Listen to the sink for `seconds`; true if any sound above the threshold. */
function probeAudioActivity(audioSource, seconds, { bin = 'ffmpeg', thresholdDb = -35, spawnImpl } = {}) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner', '-nostats', '-t', String(seconds),
      '-f', 'pulse', '-i', audioSource,
      '-af', `silencedetect=noise=${thresholdDb}dB:d=1`,
      '-f', 'null', '-',
    ];
    const { spawn } = require('child_process');
    const proc = (spawnImpl || spawn)(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let silentFromStart = false;
    let soundHeard = false;
    proc.stderr.on('data', (d) => {
      for (const line of String(d).split('\n')) {
        const event = parseSilenceLine(line);
        if (!event) continue;
        if (event.type === 'start' && event.at < 0.5) silentFromStart = true;
        if (event.type === 'end') soundHeard = true; // silence ended => sound came back
      }
    });
    proc.on('error', () => resolve(false));
    proc.on('close', () => resolve(soundHeard || !silentFromStart));
  });
}

class WatchManager {
  constructor({ config, jobManager, probeImpl = probeLink, log = console.log }) {
    this.config = config;
    this.jobManager = jobManager;
    this.probeImpl = probeImpl;
    this.log = log;
    this.entries = loadWatchStore(config.watchStoreFile);
    this.timer = null;
    this.probing = false;
  }

  list() {
    return this.entries.map(({ ...e }) => e);
  }

  add(params) {
    const entry = makeWatchEntry(params);
    this.entries.push(entry);
    this._save();
    return entry;
  }

  remove(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    const removed = this.entries.length !== before;
    if (removed) this._save();
    return removed;
  }

  _save() {
    saveWatchStore(this.config.watchStoreFile, this.entries);
  }

  start() {
    const tick = () => this.tick().catch((err) => this.log(`[watch] tick failed: ${err.message}`));
    this.timer = setInterval(tick, this.config.watchIntervalMinutes * 60 * 1000);
    this.timer.unref();
    setTimeout(tick, 5000).unref(); // first sweep shortly after boot
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick({ now = Date.now() } = {}) {
    if (this.probing) return { probed: 0, skipped: 'tick_in_progress' };
    // One recording at a time: while a job is running, re-arm checks wait.
    const activeJob = [...this.jobManager.jobs.values()].find(
      (j) => !['completed', 'failed', 'stopped'].includes(j.status),
    );
    if (activeJob) return { probed: 0, skipped: 'job_active' };

    // Re-arm triggered entries whose job finished, after the cooldown.
    for (const entry of this.entries) {
      if (entry.state !== 'triggered') continue;
      const job = this.jobManager.get(entry.jobId);
      if (job && ['completed', 'failed', 'stopped'].includes(job.status)) {
        entry.state = 'armed';
        entry.jobId = null;
        entry.nextCheckAt = new Date(now + this.config.watchRejoinCooldownMinutes * 60 * 1000).toISOString();
        this._save();
      }
    }

    const due = this.entries.filter((e) => isDue(e, now));
    this.probing = true;
    try {
      for (const entry of due) {
        entry.nextCheckAt = new Date(now + this.config.watchIntervalMinutes * 60 * 1000).toISOString();
        let result;
        try {
          result = await this.probeImpl(entry, this.config);
        } catch (err) {
          this.log(`[watch] probe failed for ${entry.meeting_url}: ${err.message}`);
          continue;
        }
        if (result.active) {
          const job = this.jobManager.create({
            meeting_url: entry.meeting_url,
            platform: entry.platform,
            bot_name: entry.bot_name || this.config.defaultBotName,
            bot_email: entry.bot_email || this.config.defaultBotEmail,
            language: entry.language || 'auto',
            max_duration_minutes: this.config.maxDurationMinutes,
            webhook_url: entry.webhook_url || this.config.defaultWebhookUrl,
            via_watch: entry.id,
          });
          entry.state = 'triggered';
          entry.jobId = job.id;
          this.log(`[watch] meeting active at ${entry.meeting_url}; started job ${job.id}`);
          this._save();
          return { probed: due.length, triggered: job.id };
        }
        this._save();
      }
      return { probed: due.length };
    } finally {
      this.probing = false;
    }
  }
}

module.exports = { WatchManager, loadWatchStore, saveWatchStore, makeWatchEntry, isDue, probeLink, probeAudioActivity };
