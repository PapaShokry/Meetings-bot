'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** job_20261202_103045_a1b2c3 — sortable, filesystem-safe, collision-resistant. */
function makeJobId(now = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `_${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `job_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}

/** A job id must never escape the recordings root. */
function safeJobDir(recordingsDir, jobId) {
  if (!/^job_[0-9]{8}_[0-9]{6}_[0-9a-f]{6}$/.test(jobId)) {
    throw new Error(`Unsafe job id: ${jobId}`);
  }
  const dir = path.join(recordingsDir, jobId);
  return dir;
}

async function ensureDir(dir) {
  await fs.promises.mkdir(dir, { recursive: true });
  return dir;
}

module.exports = { sleep, makeJobId, safeJobDir, ensureDir };
