'use strict';

const { sleep } = require('./utils');

/** POST a JSON webhook with retries and exponential backoff.
 * Never throws: webhook delivery problems must not mask the job's real status.
 * Returns { ok, attempts, skipped?, lastError?, lastStatus? }. */
async function sendWebhook(url, payload, options = {}) {
  const {
    retries = 3,
    baseDelayMs = 1000,
    fetchImpl = globalThis.fetch,
    sleepImpl = sleep,
    timeoutMs = 15000,
  } = options;

  if (!url) return { ok: false, skipped: true, attempts: 0 };

  let lastError = null;
  let lastStatus = null;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = res.status;
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, attempts: attempt, lastStatus };
      }
      lastError = new Error(`Webhook returned HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    if (attempt < retries) {
      await sleepImpl(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  return { ok: false, attempts: retries, lastError: String(lastError), lastStatus };
}

/** Build the completion/status payload described in the spec. */
function buildWebhookPayload(job) {
  return {
    job_id: job.id,
    status: job.status,
    platform: job.params.platform,
    meeting_url: job.params.meeting_url,
    started_at: job.startedAt || null,
    ended_at: job.endedAt || null,
    duration_seconds: job.durationSeconds ?? null,
    stop_reason: job.stopReason || null,
    error: job.error || null,
    files: job.artifacts
      ? {
          video_path: job.artifacts.videoPath || null,
          audio_path: job.artifacts.audioPath || null,
          transcript_txt: job.artifacts.transcriptTxt || null,
          transcript_srt: job.artifacts.transcriptSrt || null,
          transcript_json: job.artifacts.transcriptJson || null,
          public_video_url: job.artifacts.publicVideoUrl || null,
          drive_error: job.artifacts.driveError || null,
          drive_folder_url: job.artifacts.drive?.driveFolderUrl || null,
          drive_video_url: job.artifacts.drive?.videoPath?.url || null,
          drive_transcript_txt_url: job.artifacts.drive?.transcriptTxt?.url || null,
          drive_transcript_srt_url: job.artifacts.drive?.transcriptSrt?.url || null,
        }
      : null,
    transcript_text: job.transcriptText || null,
  };
}

module.exports = { sendWebhook, buildWebhookPayload };
