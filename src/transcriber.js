'use strict';

const fs = require('fs');
const path = require('path');

/** seconds -> "HH:MM:SS,mmm" (SRT format). */
function formatTimestamp(seconds) {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

function toSrt(segments) {
  return segments
    .map((seg, i) => `${i + 1}\n${formatTimestamp(seg.start)} --> ${formatTimestamp(seg.end)}\n${seg.text.trim()}\n`)
    .join('\n');
}

function toTxt(result) {
  if (result.text) return result.text.trim() + '\n';
  return result.segments.map((s) => s.text.trim()).join(' ').trim() + '\n';
}

/** OpenAI-compatible transcription (Speaches, Groq, OpenAI Whisper).
 * Uses verbose_json so we get segment timestamps for .srt output. */
async function transcribeOpenAICompatible(audioPath, { url, apiKey, model, language, fetchImpl = globalThis.fetch }) {
  const audioBuffer = await fs.promises.readFile(audioPath);
  const form = new FormData();
  form.append('file', new Blob([audioBuffer]), path.basename(audioPath));
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  if (language && language !== 'auto') form.append('language', language);

  const headers = {};
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  const res = await fetchImpl(url, { method: 'POST', headers, body: form });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Transcription failed: HTTP ${res.status} ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const segments = Array.isArray(data.segments)
    ? data.segments.map((s) => ({ start: s.start, end: s.end, text: s.text }))
    : [];
  return { text: data.text || '', segments, language: data.language || language || 'auto' };
}

/** Gemini generateContent transcription. Returns text only (no word/segment
 * timestamps), so .srt is not produced on this provider. */
async function transcribeGemini(audioPath, { apiKey, model = 'gemini-2.0-flash', language, fetchImpl = globalThis.fetch }) {
  const audioBuffer = await fs.promises.readFile(audioPath);
  const mime = audioPath.endsWith('.wav') ? 'audio/wav' : 'audio/mp3';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const prompt = language && language !== 'auto'
    ? `Transcribe this audio verbatim. The audio language is ${language}. Output only the transcript text.`
    : 'Transcribe this audio verbatim. If it mixes languages (e.g. Arabic and English), transcribe each part in its own language. Output only the transcript text.';

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{
        parts: [
          { inline_data: { mime_type: mime, data: audioBuffer.toString('base64') } },
          { text: prompt },
        ],
      }],
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Gemini transcription failed: HTTP ${res.status} ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  return { text, segments: [], language: language || 'auto' };
}

async function transcribe(audioPath, config, opts = {}) {
  const provider = config.transcriptionProvider;
  const language = opts.language || 'auto';
  switch (provider) {
    case 'local_speaches':
      return transcribeOpenAICompatible(audioPath, {
        url: config.speachesUrl, model: config.whisperModel, language, fetchImpl: opts.fetchImpl,
      });
    case 'groq':
      return transcribeOpenAICompatible(audioPath, {
        url: 'https://api.groq.com/openai/v1/audio/transcriptions',
        apiKey: config.groqApiKey, model: config.whisperModel.startsWith('whisper') ? config.whisperModel : 'whisper-large-v3',
        language, fetchImpl: opts.fetchImpl,
      });
    case 'openai':
      return transcribeOpenAICompatible(audioPath, {
        url: 'https://api.openai.com/v1/audio/transcriptions',
        apiKey: config.openaiApiKey, model: config.whisperModel.startsWith('whisper') ? config.whisperModel : 'whisper-1',
        language, fetchImpl: opts.fetchImpl,
      });
    case 'gemini':
      return transcribeGemini(audioPath, { apiKey: config.geminiApiKey, language, fetchImpl: opts.fetchImpl });
    case 'none':
      return null;
    default:
      throw new Error(`Unknown TRANSCRIPTION_PROVIDER: ${provider}`);
  }
}

/** Write transcript.txt / .srt (when segments exist) / .json next to the recording. */
async function writeTranscriptOutputs(jobDir, result) {
  const out = {};
  const txtPath = path.join(jobDir, 'transcript.txt');
  await fs.promises.writeFile(txtPath, toTxt(result));
  out.transcriptTxt = txtPath;

  if (result.segments && result.segments.length > 0) {
    const srtPath = path.join(jobDir, 'transcript.srt');
    await fs.promises.writeFile(srtPath, toSrt(result.segments));
    out.transcriptSrt = srtPath;
  }

  const jsonPath = path.join(jobDir, 'transcript.json');
  await fs.promises.writeFile(jsonPath, JSON.stringify(result, null, 2));
  out.transcriptJson = jsonPath;
  return out;
}

module.exports = { formatTimestamp, toSrt, toTxt, transcribe, transcribeOpenAICompatible, transcribeGemini, writeTranscriptOutputs };
