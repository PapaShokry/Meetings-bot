'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp } = require('../src/server');
const { JobManager } = require('../src/jobs');

const config = {
  apiSecretKey: 'test-secret',
  maxConcurrentJobs: 1,
  defaultBotName: 'Note Taker',
  defaultBotEmail: 'bot@example.com',
  defaultWebhookUrl: '',
  maxDurationMinutes: 180,
  watchIntervalMinutes: 30,
};

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve(server));
  });
}

function closeServer(server) {
  server.closeAllConnections?.();
  server.close();
}

function makeServer(runJob, watcher = null) {
  const jobManager = new JobManager({ maxConcurrent: config.maxConcurrentJobs, runJob });
  const app = createApp({ config, jobManager, watcher });
  return listen(app).then((server) => ({ server, jobManager, base: `http://127.0.0.1:${server.address().port}` }));
}

const auth = { authorization: 'Bearer test-secret', 'content-type': 'application/json' };

test('healthz needs no auth', async (t) => {
  const { server, base } = await makeServer(async () => {});
  t.after(() => closeServer(server));
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
});

test('API rejects requests without the bearer token', async (t) => {
  const { server, base } = await makeServer(async () => {});
  t.after(() => closeServer(server));
  const res = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);
});

test('join validates meeting_url and returns 202 with a job id', async (t) => {
  const { server, base } = await makeServer(async () => {});
  t.after(() => closeServer(server));

  const bad = await fetch(`${base}/api/join`, { method: 'POST', headers: auth, body: '{}' });
  assert.equal(bad.status, 400);

  const ok = await fetch(`${base}/api/join`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ meeting_url: 'https://join.freeconferencecall.com/room1' }),
  });
  assert.equal(ok.status, 202);
  const body = await ok.json();
  assert.match(body.job_id, /^job_/);
  assert.equal(body.status_url, `/api/status/${body.job_id}`);
});

test('join auto-detects platform and applies defaults', async (t) => {
  let seenParams;
  const { server, base } = await makeServer(async (job) => { seenParams = job.params; });
  t.after(() => closeServer(server));
  await fetch(`${base}/api/join`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ meeting_url: 'https://meet.google.com/abc-defg-hij' }),
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(seenParams.platform, 'google-meet');
  assert.equal(seenParams.bot_name, 'Note Taker');
  assert.equal(seenParams.webhook_url, '');
});

test('status and stop endpoints drive the job lifecycle', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { server, base, jobManager } = await makeServer(async (job, jm) => {
    jm.setStatus(job, 'recording');
    await gate; // runs until the stop endpoint releases it
  });
  t.after(() => closeServer(server));

  const joinRes = await fetch(`${base}/api/join`, {
    method: 'POST', headers: auth, body: JSON.stringify({ meeting_url: 'room1' }),
  });
  const { job_id } = await joinRes.json();

  // Wait until the worker is actually running.
  for (let i = 0; i < 50 && jobManager.get(job_id).status === 'queued'; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }

  const statusRes = await fetch(`${base}/api/status/${job_id}`, { headers: auth });
  assert.equal((await statusRes.json()).status, 'recording');

  const stopRes = await fetch(`${base}/api/stop/${job_id}`, { method: 'POST', headers: auth });
  assert.equal((await stopRes.json()).stop_requested, true);
  release();
  for (let i = 0; i < 50 && jobManager.get(job_id).status === 'recording'; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(jobManager.get(job_id).status, 'stopped');

  const missing = await fetch(`${base}/api/status/job_nope`, { headers: auth });
  assert.equal(missing.status, 404);
});

test('watch endpoints manage the watch list', async (t) => {
  const entries = [];
  const watcher = {
    add: (params) => { const e = { id: 'w1', ...params }; entries.push(e); return e; },
    list: () => entries,
    remove: (id) => { const i = entries.findIndex((e) => e.id === id); if (i < 0) return false; entries.splice(i, 1); return true; },
  };
  const jobManager = new JobManager({ maxConcurrent: 1, runJob: async () => {} });
  const app = createApp({ config, jobManager, watcher });
  const server = await listen(app);
  t.after(() => closeServer(server));
  const base = `http://127.0.0.1:${server.address().port}`;

  const bad = await fetch(`${base}/api/watch`, { method: 'POST', headers: auth, body: '{}' });
  assert.equal(bad.status, 400);

  const ok = await fetch(`${base}/api/watch`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ meeting_url: 'https://join.freeconferencecall.com/room1' }),
  });
  assert.equal(ok.status, 201);
  const body = await ok.json();
  assert.equal(body.watch_id, 'w1');
  assert.equal(entries[0].platform, 'freeconferencecall');
  assert.equal(body.check_interval_minutes, config.watchIntervalMinutes);

  const listRes = await fetch(`${base}/api/watch`, { headers: auth });
  assert.equal((await listRes.json()).length, 1);

  const del = await fetch(`${base}/api/watch/w1`, { method: 'DELETE', headers: auth });
  assert.equal(del.status, 204);
  const missing = await fetch(`${base}/api/watch/w1`, { method: 'DELETE', headers: auth });
  assert.equal(missing.status, 404);
});

test('worker failure marks the job failed', async (t) => {
  const { server, base, jobManager } = await makeServer(async () => { throw new Error('join exploded'); });
  t.after(() => closeServer(server));
  const joinRes = await fetch(`${base}/api/join`, {
    method: 'POST', headers: auth, body: JSON.stringify({ meeting_url: 'room1' }),
  });
  const { job_id } = await joinRes.json();
  for (let i = 0; i < 50 && jobManager.get(job_id).status === 'queued'; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const job = jobManager.get(job_id);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /join exploded/);
});
