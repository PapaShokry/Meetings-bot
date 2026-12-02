'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { isDriveConfigured, uploadToDrive } = require('../src/drive');

test('isDriveConfigured needs folder id and key file', () => {
  assert.equal(isDriveConfigured({ googleDriveFolderId: '', googleServiceAccountKeyFile: '/x.json' }), false);
  assert.equal(isDriveConfigured({ googleDriveFolderId: 'abc', googleServiceAccountKeyFile: '' }), false);
  assert.equal(isDriveConfigured({ googleDriveFolderId: 'abc', googleServiceAccountKeyFile: '/x.json' }), true);
});

function fakeClient(calls) {
  return {
    files: {
      create: async (req) => {
        calls.push(req);
        if (req.requestBody.mimeType === 'application/vnd.google-apps.folder') {
          return { data: { id: 'folder-1', webViewLink: 'https://drive.google.com/drive/folders/folder-1' } };
        }
        // Drain the upload stream like the real client would.
        await new Promise((resolve, reject) => {
          req.media.body.on('data', () => {});
          req.media.body.on('end', resolve);
          req.media.body.on('error', reject);
        });
        return { data: { id: `file-${calls.length}`, webViewLink: `https://drive.google.com/file/d/file-${calls.length}/view` } };
      },
    },
  };
}

test('uploadToDrive creates a per-job folder and uploads present artifacts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drv-'));
  const video = path.join(dir, 'video.mp4');
  const txt = path.join(dir, 'transcript.txt');
  fs.writeFileSync(video, 'fake-video');
  fs.writeFileSync(txt, 'fake-transcript');

  const calls = [];
  const out = await uploadToDrive('job_20261202_103045_a1b2c3', {
    videoPath: video,
    transcriptTxt: txt,
    transcriptSrt: path.join(dir, 'missing.srt'), // absent -> skipped
  }, { googleDriveFolderId: 'parent-9' }, { client: fakeClient(calls) });

  assert.equal(calls[0].requestBody.name, 'job_20261202_103045_a1b2c3');
  assert.deepEqual(calls[0].requestBody.parents, ['parent-9']);
  const uploaded = calls.slice(1).map((c) => c.requestBody.name).sort();
  assert.deepEqual(uploaded, ['transcript.txt', 'video.mp4']);
  assert.equal(calls[1].media.mimeType.startsWith('video/') || calls[2].media.mimeType.startsWith('video/'), true);
  assert.equal(out.driveFolderUrl, 'https://drive.google.com/drive/folders/folder-1');
  assert.match(out.videoPath.url, /^https:\/\/drive\.google\.com\/file\/d\//);
  assert.equal(out.transcriptSrt, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});
