'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { formatTimestamp, toSrt, toTxt, transcribeOpenAICompatible, transcribe, writeTranscriptOutputs } = require('../src/transcriber');

test('formatTimestamp produces SRT timestamps', () => {
  assert.equal(formatTimestamp(0), '00:00:00,000');
  assert.equal(formatTimestamp(1.5), '00:00:01,500');
  assert.equal(formatTimestamp(3661.25), '01:01:01,250');
  assert.equal(formatTimestamp(-5), '00:00:00,000');
});

test('toSrt numbers segments and trims text', () => {
  const srt = toSrt([
    { start: 0, end: 2.5, text: ' hello ' },
    { start: 2.5, end: 5, text: 'world' },
  ]);
  assert.equal(srt, '1\n00:00:00,000 --> 00:00:02,500\nhello\n\n2\n00:00:02,500 --> 00:00:05,000\nworld\n');
});

test('toTxt prefers whole text, falls back to segments', () => {
  assert.equal(toTxt({ text: '  full text ' }), 'full text\n');
  assert.equal(toTxt({ segments: [{ text: ' a ' }, { text: 'b' }] }), 'a b\n');
});

test('transcribeOpenAICompatible posts multipart form and maps segments', async () => {
  const tmpAudio = path.join(os.tmpdir(), `t-${Date.now()}.mp3`);
  fs.writeFileSync(tmpAudio, Buffer.from([0x49, 0x44, 0x33])); // ID3 header bytes

  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    const fd = init.body;
    assert.equal(fd.get('model'), 'Systran/faster-whisper-small');
    assert.equal(fd.get('response_format'), 'verbose_json');
    assert.equal(fd.get('language'), 'ar');
    assert.ok(fd.get('file') instanceof Blob);
    return {
      ok: true,
      json: async () => ({ text: 'مرحبا', language: 'ar', segments: [{ start: 0, end: 1, text: 'مرحبا' }] }),
    };
  };

  const result = await transcribeOpenAICompatible(tmpAudio, {
    url: 'http://speaches:8000/v1/audio/transcriptions',
    model: 'Systran/faster-whisper-small', language: 'ar', fetchImpl,
  });
  assert.equal(seen.url, 'http://speaches:8000/v1/audio/transcriptions');
  assert.equal(result.text, 'مرحبا');
  assert.deepEqual(result.segments, [{ start: 0, end: 1, text: 'مرحبا' }]);
  fs.unlinkSync(tmpAudio);
});

test('transcribeOpenAICompatible throws on HTTP error', async () => {
  const tmpAudio = path.join(os.tmpdir(), `t-${Date.now()}.mp3`);
  fs.writeFileSync(tmpAudio, 'x');
  const fetchImpl = async () => ({ ok: false, status: 503, text: async () => 'model loading' });
  await assert.rejects(
    transcribeOpenAICompatible(tmpAudio, { url: 'http://x/v1/audio/transcriptions', model: 'm', fetchImpl }),
    /HTTP 503/,
  );
  fs.unlinkSync(tmpAudio);
});

test('transcribe dispatches per provider and rejects unknown ones', async () => {
  const config = { transcriptionProvider: 'nope' };
  await assert.rejects(transcribe('/tmp/none.mp3', config), /Unknown TRANSCRIPTION_PROVIDER/);
  assert.equal(await transcribe('/tmp/none.mp3', { transcriptionProvider: 'none' }), null);
});

test('writeTranscriptOutputs writes txt/srt/json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-'));
  const out = await writeTranscriptOutputs(dir, {
    text: 'hello world',
    segments: [{ start: 0, end: 1, text: 'hello world' }],
    language: 'en',
  });
  assert.equal(fs.readFileSync(out.transcriptTxt, 'utf8'), 'hello world\n');
  assert.ok(fs.readFileSync(out.transcriptSrt, 'utf8').startsWith('1\n00:00:00,000'));
  assert.equal(JSON.parse(fs.readFileSync(out.transcriptJson, 'utf8')).language, 'en');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('writeTranscriptOutputs skips srt without segments', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-'));
  const out = await writeTranscriptOutputs(dir, { text: 'only text', segments: [] });
  assert.equal(out.transcriptSrt, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});
