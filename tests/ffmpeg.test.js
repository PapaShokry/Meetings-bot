'use strict';

/** Integration test for the real ffmpeg pipeline (capture -> crash-safe .mkv
 * -> remux .mp4 -> 16kHz mono audio extract), using lavfi test sources so it
 * runs without Xvfb/PulseAudio. Skipped automatically when ffmpeg is absent. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const { buildCaptureArgs, startRecording, runFfmpeg, remuxToMp4, extractAudio } = require('../src/recorder');

function ffmpegAvailable() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}
const hasFfmpeg = ffmpegAvailable();

function probe(file, args) {
  return execFileSync('ffprobe', ['-v', 'error', ...args, file], { encoding: 'utf8' }).trim();
}

test('buildCaptureArgs uses x11grab + pulse with crash-safe defaults', () => {
  const args = buildCaptureArgs({ outputPath: '/tmp/out.mkv', width: 1280, height: 720, fps: 20 });
  const s = args.join(' ');
  assert.match(s, /-f x11grab -video_size 1280x720 -framerate 20 -i :99/);
  assert.match(s, /-f pulse -i meeting_audio\.monitor/);
  assert.match(s, /-c:v libx264 -preset veryfast -crf 28 -pix_fmt yuv420p/);
  assert.match(s, /-c:a aac -b:a 128k/);
  assert.ok(s.endsWith('/tmp/out.mkv'));
});

test('full capture -> remux -> extract pipeline', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-'));
  const mkv = path.join(dir, 'recording.mkv');
  const mp4 = path.join(dir, 'video.mp4');
  const mp3 = path.join(dir, 'audio.mp3');

  // Capture 2s of generated video + audio through the real arg builder.
  const rec = startRecording({
    outputPath: mkv,
    durationSeconds: 2,
    videoInput: ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10'],
    audioInput: ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'],
  });
  await new Promise((resolve, reject) => {
    rec.proc.on('close', resolve);
    rec.proc.on('error', reject);
  });
  assert.ok(fs.statSync(mkv).size > 1000, 'mkv should have content');
  assert.equal(probe(mkv, ['-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0']), 'h264');

  await remuxToMp4(mkv, mp4);
  assert.ok(fs.statSync(mp4).size > 1000, 'mp4 should have content');
  const duration = Number.parseFloat(probe(mp4, ['-show_entries', 'format=duration', '-of', 'csv=p=0']));
  assert.ok(duration > 1 && duration < 4, `mp4 duration ~2s, got ${duration}`);

  await extractAudio(mp4, mp3);
  assert.ok(fs.statSync(mp3).size > 500, 'mp3 should have content');
  assert.equal(probe(mp3, ['-show_entries', 'stream=sample_rate', '-of', 'csv=p=0']), '16000');
  assert.equal(probe(mp3, ['-show_entries', 'stream=channels', '-of', 'csv=p=0']), '1');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('graceful stop finalizes a running capture (crash-safe stop path)', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-'));
  const mkv = path.join(dir, 'recording.mkv');

  const rec = startRecording({
    outputPath: mkv,
    videoInput: ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10'],
    audioInput: ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'],
  });
  await new Promise((r) => setTimeout(r, 1500));
  await rec.stop();
  assert.ok(fs.statSync(mkv).size > 500, 'finalized mkv should have content after stop');
  const duration = Number.parseFloat(probe(mkv, ['-show_entries', 'format=duration', '-of', 'csv=p=0']));
  assert.ok(duration > 0.5, `mkv should hold ~1.5s, got ${duration}`);
  fs.rmSync(dir, { recursive: true, force: true });
});
