'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');

const {
  WatchManager, loadWatchStore, saveWatchStore, makeWatchEntry, isDue, probeAudioActivity,
} = require('../src/watcher');

test('watch store round-trips and tolerates a missing file', () => {
  const file = path.join(os.tmpdir(), `watch-${Date.now()}`, 'links.json');
  assert.deepEqual(loadWatchStore(file), []);
  const entries = [makeWatchEntry({ meeting_url: 'room1', platform: 'freeconferencecall' })];
  saveWatchStore(file, entries);
  assert.deepEqual(loadWatchStore(file), entries);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('isDue only fires for armed entries past their check time', () => {
  const now = Date.now();
  const armed = makeWatchEntry({ meeting_url: 'r', platform: 'freeconferencecall' });
  armed.nextCheckAt = new Date(now - 1000).toISOString();
  assert.equal(isDue(armed, now), true);
  armed.nextCheckAt = new Date(now + 60000).toISOString();
  assert.equal(isDue(armed, now), false);
  armed.nextCheckAt = new Date(now - 1000).toISOString();
  armed.state = 'triggered';
  assert.equal(isDue(armed, now), false);
});

function fakeJobManager() {
  const jobs = new Map();
  let seq = 0;
  return {
    jobs,
    get: (id) => jobs.get(id) || null,
    create: (params) => {
      seq += 1;
      const job = { id: `job_test_${seq}`, params, status: 'queued' };
      jobs.set(job.id, job);
      return job;
    },
  };
}

function makeManager({ jobManager, probeImpl, storeFile }) {
  const config = {
    watchStoreFile: storeFile,
    watchIntervalMinutes: 30,
    watchRejoinCooldownMinutes: 30,
    maxDurationMinutes: 180,
    defaultBotName: 'Recording bot',
    defaultBotEmail: '',
    defaultWebhookUrl: '',
    audioSink: 'meeting_audio',
    watchAudioProbeSeconds: 10,
    silenceThresholdDb: -35,
    ffmpegBin: 'ffmpeg',
  };
  return new WatchManager({ config, jobManager, probeImpl, log: () => {} });
}

test('tick triggers a job when the probe finds an active meeting', async () => {
  const storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w-')), 'links.json');
  const jobManager = fakeJobManager();
  const manager = makeManager({ jobManager, storeFile, probeImpl: async () => ({ active: true, people: true, audioActive: true }) });
  const entry = manager.add({ meeting_url: 'room1', platform: 'freeconferencecall', webhook_url: 'http://hook' });

  const result = await manager.tick();
  assert.equal(result.triggered, jobManager.get(entry.jobId).id);
  const job = jobManager.get(entry.jobId);
  assert.equal(job.params.meeting_url, 'room1');
  assert.equal(job.params.via_watch, entry.id);
  assert.equal(manager.list()[0].state, 'triggered');
  fs.rmSync(path.dirname(storeFile), { recursive: true, force: true });
});

test('tick does not trigger when the meeting is inactive, and schedules the next check', async () => {
  const storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w-')), 'links.json');
  const jobManager = fakeJobManager();
  const manager = makeManager({ jobManager, storeFile, probeImpl: async () => ({ active: false, people: false, audioActive: false }) });
  manager.add({ meeting_url: 'room1', platform: 'freeconferencecall' });

  const result = await manager.tick();
  assert.equal(result.triggered, undefined);
  assert.equal(jobManager.jobs.size, 0);
  const next = Date.parse(manager.list()[0].nextCheckAt);
  assert.ok(next > Date.now() + 25 * 60 * 1000, 'next check ~30 minutes out');
  fs.rmSync(path.dirname(storeFile), { recursive: true, force: true });
});

test('tick skips while a job is active, and re-arms after cooldown', async () => {
  const storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w-')), 'links.json');
  const jobManager = fakeJobManager();
  const manager = makeManager({ jobManager, storeFile, probeImpl: async () => ({ active: true }) });
  const entry = manager.add({ meeting_url: 'room1', platform: 'freeconferencecall' });

  // A job is running -> no probing at all.
  jobManager.create({ meeting_url: 'other', platform: 'freeconferencecall' }).status = 'recording';
  assert.equal((await manager.tick()).skipped, 'job_active');

  // Finish the watched job -> entry re-arms only after the cooldown.
  jobManager.jobs.clear();
  const finished = jobManager.create({ meeting_url: 'room1', platform: 'freeconferencecall' });
  finished.status = 'completed';
  entry.state = 'triggered';
  entry.jobId = finished.id;
  const now = Date.now();
  await manager.tick({ now });
  const rearmed = manager.list()[0];
  assert.equal(rearmed.state, 'armed');
  assert.ok(Date.parse(rearmed.nextCheckAt) > now + 25 * 60 * 1000, 'cooldown applies before re-probing');
  fs.rmSync(path.dirname(storeFile), { recursive: true, force: true });
});

test('remove deletes entries', () => {
  const storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w-')), 'links.json');
  const manager = makeManager({ jobManager: fakeJobManager(), storeFile, probeImpl: async () => ({ active: false }) });
  const entry = manager.add({ meeting_url: 'room1', platform: 'freeconferencecall' });
  assert.equal(manager.remove(entry.id), true);
  assert.equal(manager.remove('nope'), false);
  assert.equal(manager.list().length, 0);
  fs.rmSync(path.dirname(storeFile), { recursive: true, force: true });
});

function fakeSpawn(stderrLines) {
  return () => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => {};
    setImmediate(() => {
      proc.stderr.emit('data', Buffer.from(stderrLines.join('\n')));
      proc.emit('close', 0);
    });
    return proc;
  };
}

test('probeAudioActivity: sound within the window means active', async () => {
  const active = await probeAudioActivity('meeting_audio.monitor', 10, {
    spawnImpl: fakeSpawn(['[silencedetect] silence_end: 3.2 | silence_duration: 3.2']),
  });
  assert.equal(active, true);
});

test('probeAudioActivity: silence from the start with no end means inactive', async () => {
  const active = await probeAudioActivity('meeting_audio.monitor', 10, {
    spawnImpl: fakeSpawn(['[silencedetect] silence_start: 0.0']),
  });
  assert.equal(active, false);
});
