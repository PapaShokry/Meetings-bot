'use strict';

/** End-to-end worker test: runs the real pipeline (join -> record -> remux ->
 * audio extract -> webhook) with a mock meeting adapter and lavfi ffmpeg
 * inputs. Needs ffmpeg; skipped when unavailable. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const { runMeetingJob } = require('../src/worker');
const { ADAPTERS } = require('../src/adapters');
const { makeJobId } = require('../src/utils');

function ffmpegAvailable() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

function fakePage() {
  return {
    waitForTimeout: (ms) => new Promise((r) => setTimeout(r, ms)),
    isClosed: () => false,
  };
}

test('worker pipeline: join -> record -> remux -> extract -> completed webhook', {
  skip: !ffmpegAvailable() && 'ffmpeg not installed',
}, async () => {
  let joined = false;
  let pollCount = 0;
  ADAPTERS['mock-meeting'] = {
    platform: 'mock-meeting',
    join: async (session) => { joined = true; session.page = fakePage(); },
    isInLobby: async () => false,
    isInMeeting: async () => true,
    isEnded: async () => { pollCount += 1; return pollCount >= 3; }, // ends after ~3 polls
    participantCount: async () => 2,
    leave: async () => {},
  };

  const webhooks = [];
  const webhookServer = require('http').createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { webhooks.push(JSON.parse(body)); res.writeHead(200); res.end(); });
  });
  await new Promise((r) => webhookServer.listen(0, r));
  const webhookUrl = `http://127.0.0.1:${webhookServer.address().port}/hook`;

  const recordingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-'));
  const config = {
    recordingsDir,
    ffmpegBin: 'ffmpeg',
    audioSink: 'meeting_audio',
    display: ':99',
    displayWidth: 320,
    displayHeight: 180,
    videoFps: 10,
    ffmpegPreset: 'ultrafast',
    ffmpegCrf: 30,
    monitorPollMs: 50,
    maxDurationMinutes: 1,
    aloneTimeoutMinutes: 1,
    silenceTimeoutMinutes: 1,
    silenceThresholdDb: -35,
    silenceMinEventSeconds: 5,
    transcriptionProvider: 'none',
    webhookRetries: 2,
    defaultWebhookUrl: webhookUrl,
    s3Endpoint: '',
    s3Bucket: '',
    captureOverrides: {
      videoInput: ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10'],
      audioInput: ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'],
    },
  };

  const job = {
    id: makeJobId(),
    params: { platform: 'mock-meeting', meeting_url: 'mock://room', language: 'auto' },
    status: 'queued', error: null, stopReason: null, stopRequested: false,
    startedAt: null, endedAt: null, durationSeconds: null, transcriptText: null,
    artifacts: null, _stopHandle: null, createdAt: new Date().toISOString(),
  };
  const jobManager = { setStatus: (j, s, extra = {}) => { j.status = s; Object.assign(j, extra); } };

  // The worker calls base.launchBrowser through the shared module object, so
  // stub it to avoid launching a real browser in this environment.
  const base = require('../src/adapters/base');
  const origLaunch = base.launchBrowser;
  base.launchBrowser = async () => ({ browser: { close: async () => {} }, context: {}, page: fakePage() });
  try {
    await runMeetingJob(job, jobManager, config);
  } finally {
    base.launchBrowser = origLaunch;
    delete ADAPTERS['mock-meeting'];
  }

  assert.ok(joined, 'adapter join ran');
  assert.equal(job.status, 'completed');
  assert.equal(job.stopReason, 'meeting_ended');
  assert.ok(fs.existsSync(job.artifacts.videoPath), 'video.mp4 exists');
  assert.ok(fs.existsSync(job.artifacts.audioPath), 'audio.mp3 exists');
  assert.ok(fs.statSync(job.artifacts.videoPath).size > 500);
  const statuses = webhooks.map((w) => w.status);
  assert.deepEqual(statuses, ['joining', 'recording', 'transcribing', 'completed']);
  assert.equal(webhooks.at(-1).job_id, job.id);

  webhookServer.closeAllConnections?.();
  webhookServer.close();
  fs.rmSync(recordingsDir, { recursive: true, force: true });
});
