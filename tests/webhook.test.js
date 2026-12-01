'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sendWebhook, buildWebhookPayload } = require('../src/webhook');

test('sendWebhook skips empty url without throwing', async () => {
  const res = await sendWebhook('', { a: 1 });
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
});

test('sendWebhook retries with exponential backoff until 2xx', async () => {
  const delays = [];
  const sleepImpl = async (ms) => { delays.push(ms); };
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { status: calls < 3 ? 500 : 200 };
  };
  const res = await sendWebhook('http://hook', { a: 1 }, { retries: 3, baseDelayMs: 100, fetchImpl, sleepImpl });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 3);
  assert.deepEqual(delays, [100, 200]);
});

test('sendWebhook gives up after retries and reports the last error', async () => {
  const fetchImpl = async () => { throw new Error('connection refused'); };
  const res = await sendWebhook('http://hook', {}, { retries: 2, fetchImpl, sleepImpl: async () => {} });
  assert.equal(res.ok, false);
  assert.equal(res.attempts, 2);
  assert.match(res.lastError, /connection refused/);
});

test('buildWebhookPayload matches the spec shape', () => {
  const payload = buildWebhookPayload({
    id: 'job_20261202_100000_abc123',
    status: 'completed',
    params: { platform: 'freeconferencecall', meeting_url: 'https://join.freeconferencecall.com/room' },
    startedAt: '2026-12-02T10:00:00Z',
    endedAt: '2026-12-02T10:45:12Z',
    durationSeconds: 2712,
    artifacts: {
      videoPath: '/recordings/job_x/video.mp4',
      audioPath: '/recordings/job_x/audio.mp3',
      transcriptTxt: '/recordings/job_x/transcript.txt',
      transcriptSrt: '/recordings/job_x/transcript.srt',
      publicVideoUrl: 'https://r2.example.com/recordings/job_x/video.mp4',
    },
    transcriptText: 'Full transcribed text...',
  });
  assert.equal(payload.job_id, 'job_20261202_100000_abc123');
  assert.equal(payload.status, 'completed');
  assert.equal(payload.platform, 'freeconferencecall');
  assert.equal(payload.duration_seconds, 2712);
  assert.equal(payload.files.public_video_url, 'https://r2.example.com/recordings/job_x/video.mp4');
  assert.equal(payload.transcript_text, 'Full transcribed text...');
});
