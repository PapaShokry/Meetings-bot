'use strict';

/** Structural checks on docker-compose.yml and .env.example so the default
 * (low-RAM) install can never silently re-grow the Speaches dependency or
 * publish a public port. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const compose = fs.readFileSync(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8');
const envExample = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');

const recorderBlock = compose.split('\n  speaches:')[0];

test('recorder has no hard dependency on the profiled speaches service', () => {
  assert.ok(!/depends_on/.test(recorderBlock), 'default service must start without speaches');
});

test('speaches is behind the local-whisper profile only', () => {
  assert.match(compose, /speaches:[\s\S]*profiles: \["local-whisper"\]/);
});

test('host port is published loopback-only', () => {
  assert.match(compose, /"127\.0\.0\.1:3005:3005"/);
  assert.ok(!/"3005:3005"/.test(compose), 'must not publish on all interfaces');
});

test('recorder memory is capped', () => {
  assert.match(recorderBlock, /mem_limit: \d+m/);
});

test('.env.example defaults to transcription off and container host binding', () => {
  assert.match(envExample, /^TRANSCRIPTION_PROVIDER=none$/m);
  assert.match(envExample, /^HOST=0\.0\.0\.0$/m);
});

test('loadConfig defaults match the low-RAM profile', () => {
  const { loadConfig } = require('../src/config');
  const cfg = loadConfig({});
  assert.equal(cfg.host, '0.0.0.0');
  assert.equal(cfg.maxConcurrentJobs, 1);
  assert.equal(cfg.videoFps, 15);
  assert.equal(cfg.ffmpegThreads, 2);
  assert.equal(cfg.deleteLocalAfterUpload, false);
  assert.equal(cfg.transcriptionProvider, 'none');
});
