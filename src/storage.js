'use strict';

const fs = require('fs');
const path = require('path');
const { safeJobDir, ensureDir } = require('./utils');

async function ensureJobDir(recordingsDir, jobId) {
  return ensureDir(safeJobDir(recordingsDir, jobId));
}

/** Delete job directories (and their raw .mp4/.wav contents) older than
 * retentionDays, so the VPS disk never fills up. Returns the removed ids. */
async function cleanupOldRecordings(recordingsDir, retentionDays, { now = Date.now() } = {}) {
  const removed = [];
  let entries;
  try {
    entries = await fs.promises.readdir(recordingsDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return removed;
    throw err;
  }
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('job_')) continue;
    const dir = path.join(recordingsDir, entry.name);
    const stat = await fs.promises.stat(dir).catch(() => null);
    if (stat && stat.mtimeMs < cutoff) {
      await fs.promises.rm(dir, { recursive: true, force: true });
      removed.push(entry.name);
    }
  }
  return removed;
}

/** Periodic retention sweep. Returns a stop() function. */
function startRetentionLoop(config, { intervalMs = config.retentionSweepMinutes * 60 * 1000, log = console.log } = {}) {
  const sweep = async () => {
    try {
      const removed = await cleanupOldRecordings(config.recordingsDir, config.retentionDays);
      if (removed.length > 0) log(`[retention] removed ${removed.length} old job dir(s): ${removed.join(', ')}`);
    } catch (err) {
      log(`[retention] sweep failed: ${err.message}`);
    }
  };
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer), sweep };
}

/** Optional S3/R2/B2 upload. Uses the AWS SDK lazily so it is only required
 * when S3_ENDPOINT + S3_BUCKET are configured:
 *   npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner
 * Returns { publicVideoUrl }. */
async function uploadToS3(jobId, files, config) {
  if (!config.s3Endpoint || !config.s3Bucket) return null;
  let S3Client, PutObjectCommand, GetObjectCommand, getSignedUrl;
  try {
    ({ S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3'));
    ({ getSignedUrl } = require('@aws-sdk/s3-request-presigner'));
  } catch {
    throw new Error('S3 upload configured but @aws-sdk/client-s3 is not installed. Run: npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner');
  }
  const client = new S3Client({
    endpoint: config.s3Endpoint,
    region: config.s3Region,
    credentials: { accessKeyId: config.s3AccessKeyId, secretAccessKey: config.s3SecretAccessKey },
    forcePathStyle: true,
  });
  let publicVideoUrl = null;
  for (const [key, localPath] of Object.entries(files)) {
    if (!localPath) continue;
    const objectKey = `recordings/${jobId}/${path.basename(localPath)}`;
    await client.send(new PutObjectCommand({
      Bucket: config.s3Bucket, Key: objectKey, Body: fs.createReadStream(localPath),
    }));
    if (key === 'videoPath') {
      publicVideoUrl = config.s3PublicBaseUrl
        ? `${config.s3PublicBaseUrl.replace(/\/$/, '')}/${objectKey}`
        : await getSignedUrl(client, new GetObjectCommand({ Bucket: config.s3Bucket, Key: objectKey }), { expiresIn: 7 * 24 * 3600 });
    }
  }
  return { publicVideoUrl };
}

module.exports = { ensureJobDir, cleanupOldRecordings, startRetentionLoop, uploadToS3 };
