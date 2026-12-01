'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { cleanupOldRecordings, ensureJobDir } = require('../src/storage');
const { makeJobId, safeJobDir } = require('../src/utils');

test('makeJobId is sortable and filesystem-safe', () => {
  const id = makeJobId(new Date(Date.UTC(2026, 11, 2, 10, 30, 45)));
  assert.match(id, /^job_20261202_103045_[0-9a-f]{6}$/);
});

test('safeJobDir rejects path escapes', () => {
  assert.throws(() => safeJobDir('/recordings', '../etc'), /Unsafe job id/);
  assert.throws(() => safeJobDir('/recordings', 'job_x/../../etc'), /Unsafe job id/);
});

test('ensureJobDir creates the job directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-'));
  const dir = await ensureJobDir(root, makeJobId());
  assert.ok(fs.existsSync(dir));
  fs.rmSync(root, { recursive: true, force: true });
});

test('cleanupOldRecordings removes only old job dirs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-'));
  const oldDir = path.join(root, 'job_20200101_000000_aaaaaa');
  const newDir = path.join(root, 'job_20261202_000000_bbbbbb');
  const keepDir = path.join(root, 'not-a-job');
  for (const d of [oldDir, newDir, keepDir]) fs.mkdirSync(d);
  const past = new Date(Date.now() - 10 * 24 * 3600 * 1000);
  fs.utimesSync(oldDir, past, past);
  fs.utimesSync(keepDir, past, past);

  const removed = await cleanupOldRecordings(root, 7);
  assert.deepEqual(removed, ['job_20200101_000000_aaaaaa']);
  assert.ok(!fs.existsSync(oldDir));
  assert.ok(fs.existsSync(newDir));
  assert.ok(fs.existsSync(keepDir)); // only job_* dirs are touched
  fs.rmSync(root, { recursive: true, force: true });
});

test('cleanupOldRecordings tolerates a missing recordings dir', async () => {
  const removed = await cleanupOldRecordings(path.join(os.tmpdir(), 'does-not-exist-xyz'), 7);
  assert.deepEqual(removed, []);
});
