'use strict';

const { spawn } = require('child_process');

/** Build the ffmpeg capture argument list. Inputs are injectable so the exact
 * same pipeline can be tested against lavfi sources without Xvfb/PulseAudio. */
function buildCaptureArgs({
  display = ':99', audioSource = 'meeting_audio.monitor',
  width = 1280, height = 720, fps = 15, preset = 'veryfast', crf = 28, threads = 2,
  outputPath, durationSeconds = null, videoInput = null, audioInput = null,
}) {
  const args = ['-hide_banner', '-loglevel', 'warning'];
  args.push(...(videoInput || ['-f', 'x11grab', '-video_size', `${width}x${height}`, '-framerate', String(fps), '-i', display]));
  args.push(...(audioInput || ['-f', 'pulse', '-i', audioSource]));
  // Crash-safe: .mkv tolerates a killed process; remuxed to .mp4 afterwards.
  args.push('-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p');
  // Capped threads keep ffmpeg's CPU and memory arenas small on tiny VPSs.
  args.push('-threads', String(threads));
  args.push('-c:a', 'aac', '-b:a', '128k');
  // -t as an OUTPUT option caps the whole capture (an input-side -t would
  // limit only one input and let an infinite source run forever).
  if (durationSeconds) args.push('-t', String(durationSeconds));
  args.push('-y', outputPath);
  return args;
}

function runFfmpeg(args, { bin = 'ffmpeg' } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-500)}`));
    });
  });
}

/** Start the capture. Returns a handle with a graceful stop (writes 'q' so
 * ffmpeg finalizes the file), plus the last stderr lines for diagnostics. */
function startRecording({ outputPath, bin = 'ffmpeg', ...argsOpts }) {
  const args = buildCaptureArgs({ outputPath, ...argsOpts });
  const proc = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderrTail = '';
  proc.stderr.on('data', (d) => { stderrTail = (stderrTail + d).slice(-4000); });

  let stopped = null;
  const stop = (timeoutMs = 15000) => {
    if (!stopped) {
      stopped = new Promise((resolve, reject) => {
        const killer = setTimeout(() => {
          proc.kill('SIGKILL');
          reject(new Error(`ffmpeg did not stop within ${timeoutMs}ms; killed. stderr: ${stderrTail.slice(-500)}`));
        }, timeoutMs);
        proc.on('close', () => { clearTimeout(killer); resolve({ stderr: stderrTail }); });
        proc.on('error', (err) => { clearTimeout(killer); reject(err); });
        // 'q' asks ffmpeg to finish cleanly; fall back to SIGTERM.
        try { proc.stdin.write('q'); } catch { proc.kill('SIGTERM'); }
        setTimeout(() => { try { proc.kill('SIGTERM'); } catch { /* already gone */ } }, 5000).unref();
      });
    }
    return stopped;
  };

  return { proc, outputPath, stop, stderrTail: () => stderrTail };
}

/** Remux the crash-safe .mkv into a standard .mp4 (stream copy, fast). */
function remuxToMp4(mkvPath, mp4Path, opts = {}) {
  return runFfmpeg(['-i', mkvPath, '-c', 'copy', '-movflags', '+faststart', '-y', mp4Path], opts);
}

/** Extract a lightweight 16 kHz mono .mp3 for fast, accurate transcription. */
function extractAudio(inputPath, audioPath, opts = {}) {
  return runFfmpeg(['-i', inputPath, '-vn', '-ac', '1', '-ar', '16000', '-codec:a', 'libmp3lame', '-q:a', '4', '-y', audioPath], opts);
}

/** Parse one ffmpeg silencedetect stderr line. */
function parseSilenceLine(line) {
  let m = line.match(/silence_start:\s*([\d.]+)/);
  if (m) return { type: 'start', at: Number.parseFloat(m[1]) };
  m = line.match(/silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/);
  if (m) return { type: 'end', at: Number.parseFloat(m[1]), duration: Number.parseFloat(m[2]) };
  return null;
}

/** Tracks continuous silence from silencedetect events (pure, testable). */
class SilenceTracker {
  constructor(limitSeconds) {
    this.limitSeconds = limitSeconds;
    this.silenceStart = null; // wall-clock ms when the current silence began
    this.exceeded = false;
  }

  onEvent(event, now = Date.now()) {
    if (event.type === 'start') this.silenceStart = now;
    else if (event.type === 'end') this.silenceStart = null;
  }

  check(now = Date.now()) {
    if (!this.exceeded && this.silenceStart !== null && now - this.silenceStart >= this.limitSeconds * 1000) {
      this.exceeded = true;
      return true;
    }
    return false;
  }
}

/** Watches the meeting audio sink for continuous silence and fires onExceeded. */
function startSilenceMonitor({
  audioSource, thresholdDb = -35, minEventSeconds = 5, limitSeconds,
  onExceeded, bin = 'ffmpeg', pollMs = 1000,
}) {
  const tracker = new SilenceTracker(limitSeconds);
  const proc = spawn(bin, [
    '-hide_banner', '-nostats', '-f', 'pulse', '-i', audioSource,
    '-af', `silencedetect=noise=${thresholdDb}dB:d=${minEventSeconds}`,
    '-f', 'null', '-',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr.on('data', (d) => {
    for (const line of String(d).split('\n')) {
      const event = parseSilenceLine(line);
      if (event) tracker.onEvent(event);
    }
  });
  const timer = setInterval(() => {
    if (tracker.check()) { clearInterval(timer); onExceeded(); }
  }, pollMs);
  timer.unref();
  return {
    tracker,
    stop: () => { clearInterval(timer); try { proc.kill('SIGTERM'); } catch { /* gone */ } },
  };
}

module.exports = {
  buildCaptureArgs, startRecording, runFfmpeg, remuxToMp4, extractAudio,
  parseSilenceLine, SilenceTracker, startSilenceMonitor,
};
