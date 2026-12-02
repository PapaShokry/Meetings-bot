'use strict';

const fs = require('fs');
const path = require('path');
const { getAdapter } = require('./adapters');
const base = require('./adapters/base');
const { decideStop } = base;
const { startRecording, remuxToMp4, extractAudio, startSilenceMonitor } = require('./recorder');
const { transcribe, writeTranscriptOutputs } = require('./transcriber');
const { ensureJobDir, uploadToS3 } = require('./storage');
const { isDriveConfigured, uploadToDrive, describeDriveError } = require('./drive');
const { sendWebhook, buildWebhookPayload } = require('./webhook');

/** Full pipeline for one meeting job:
 * join -> lobby wait -> record (Xvfb + PulseAudio sink via ffmpeg)
 * -> auto-leave triggers -> graceful stop + remux -> audio extract
 * -> transcribe -> optional S3 upload -> completion webhook.
 * Always crash-safe: the finally block finalizes whatever recording exists. */
async function runMeetingJob(job, jobManager, config) {
  const adapter = getAdapter(job.params.platform);
  const jobDir = await ensureJobDir(config.recordingsDir, job.id);
  job.artifacts = { dir: jobDir };
  const webhookUrl = job.params.webhook_url || config.defaultWebhookUrl;

  const fireWebhook = () => sendWebhook(webhookUrl, buildWebhookPayload(job), { retries: config.webhookRetries })
    .catch((err) => console.error(`[${job.id}] webhook error: ${err.message}`));
  const setStatus = async (status, extra = {}) => { jobManager.setStatus(job, status, extra); await fireWebhook(); };

  const mkvPath = path.join(jobDir, 'recording.mkv');
  let session = null;
  let recording = null;
  let silenceMonitor = null;
  let silenceExceeded = false;

  job.startedAt = new Date().toISOString();

  try {
    session = await base.launchBrowser(config);
    job._stopHandle = { stop: async (reason) => { job.stopReason = reason; } };

    await setStatus('joining');
    await adapter.join(session, job.params, config);

    // Lobby / waiting room: poll for admission up to the configured timeout.
    const lobbyDeadline = Date.now() + config.lobbyTimeoutMinutes * 60 * 1000;
    while (!job.stopRequested && await adapter.isInLobby(session).catch(() => false)) {
      if (Date.now() > lobbyDeadline) {
        throw new Error(`Not admitted to the meeting within ${config.lobbyTimeoutMinutes} minutes`);
      }
      await session.page.waitForTimeout(3000);
    }
    if (job.stopRequested) throw new Error('Stopped before joining finished');

    // Start capture: virtual display + dedicated PulseAudio null sink.
    recording = startRecording({
      outputPath: mkvPath,
      bin: config.ffmpegBin,
      display: config.display,
      audioSource: `${config.audioSink}.monitor`,
      width: config.displayWidth,
      height: config.displayHeight,
      fps: config.videoFps,
      preset: config.ffmpegPreset,
      crf: config.ffmpegCrf,
      threads: config.ffmpegThreads,
      // Test hook: inject lavfi inputs so the pipeline runs without Xvfb/PulseAudio.
      ...(config.captureOverrides || {}),
    });
    await setStatus('recording');

    if (!config.captureOverrides) {
      silenceMonitor = startSilenceMonitor({
        audioSource: `${config.audioSink}.monitor`,
        thresholdDb: config.silenceThresholdDb,
        minEventSeconds: config.silenceMinEventSeconds,
        limitSeconds: config.silenceTimeoutMinutes * 60,
        onExceeded: () => { silenceExceeded = true; },
        bin: config.ffmpegBin,
      });
    }

    // Auto-leave triggers: host ended, alone, silence, hard cap, manual stop.
    let aloneSince = null;
    for (;;) {
      const ended = await adapter.isEnded(session).catch(() => true);
      let participants = null;
      try { participants = await adapter.participantCount(session); } catch { participants = null; }
      if (participants !== null && participants <= 1) aloneSince = aloneSince ?? Date.now();
      else aloneSince = null;

      const reason = decideStop({
        ended,
        participants,
        aloneSinceMs: aloneSince,
        silenceExceeded,
        stopRequested: job.stopRequested,
        elapsedMinutes: (Date.now() - new Date(job.startedAt)) / 60000,
        maxDurationMinutes: job.params.max_duration_minutes || config.maxDurationMinutes,
        aloneTimeoutMinutes: config.aloneTimeoutMinutes,
      });
      if (reason) { job.stopReason = job.stopReason || reason; break; }
      await session.page.waitForTimeout(config.monitorPollMs || 5000);
    }
    await adapter.leave(session).catch(() => {});
  } catch (err) {
    job.endedAt = new Date().toISOString();
    await setStatus('failed', { error: err.message });
    throw err;
  } finally {
    if (silenceMonitor) silenceMonitor.stop();
    if (recording) await recording.stop().catch((err) => console.error(`[${job.id}] ffmpeg stop: ${err.message}`));
    if (session) await session.browser.close().catch(() => {});
  }

  // Post-processing runs for every stop reason (manual, silence, alone, cap).
  await setStatus('transcribing');
  const mp4Path = path.join(jobDir, 'video.mp4');
  const audioPath = path.join(jobDir, 'audio.mp3');
  if (fs.existsSync(mkvPath)) {
    await remuxToMp4(mkvPath, mp4Path, { bin: config.ffmpegBin });
    job.artifacts.videoPath = mp4Path;
    await extractAudio(mp4Path, audioPath, { bin: config.ffmpegBin });
    job.artifacts.audioPath = audioPath;

    const transcript = await transcribe(audioPath, config, { language: job.params.language })
      .catch((err) => { console.error(`[${job.id}] transcription: ${err.message}`); return null; });
    if (transcript) {
      Object.assign(job.artifacts, await writeTranscriptOutputs(jobDir, transcript));
      job.transcriptText = transcript.text;
    }

    if (config.s3Endpoint && config.s3Bucket) {
      const upload = await uploadToS3(job.id, {
        videoPath: job.artifacts.videoPath,
        audioPath: job.artifacts.audioPath,
        transcriptTxt: job.artifacts.transcriptTxt,
        transcriptSrt: job.artifacts.transcriptSrt,
      }, config).catch((err) => { console.error(`[${job.id}] S3 upload: ${err.message}`); return null; });
      if (upload && upload.publicVideoUrl) job.artifacts.publicVideoUrl = upload.publicVideoUrl;
    }

    if (isDriveConfigured(config)) {
      const drive = await uploadToDrive(job.id, {
        videoPath: job.artifacts.videoPath,
        audioPath: job.artifacts.audioPath,
        transcriptTxt: job.artifacts.transcriptTxt,
        transcriptSrt: job.artifacts.transcriptSrt,
      }, config, { client: config._driveClient }).catch((err) => {
        job.artifacts.driveError = describeDriveError(err);
        console.error(`[${job.id}] Drive upload failed: ${job.artifacts.driveError}`);
        return null;
      });
      if (drive) job.artifacts.drive = drive;
    }

    // Small-VPS mode: once anything uploaded successfully, drop the heavy
    // local media (transcripts always stay local).
    if (config.deleteLocalAfterUpload && (job.artifacts.drive || job.artifacts.publicVideoUrl)) {
      for (const file of [mkvPath, mp4Path, audioPath]) {
        fs.rmSync(file, { force: true });
      }
      job.artifacts.localMediaDeleted = true;
    }
  }

  job.endedAt = new Date().toISOString();
  await setStatus(job.stopRequested ? 'stopped' : 'completed');
}

module.exports = { runMeetingJob };
