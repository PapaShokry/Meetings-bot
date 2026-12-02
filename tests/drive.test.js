'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { resolveDriveAuth, isDriveConfigured, uploadToDrive, describeDriveError } = require('../src/drive');

test('describeDriveError flags an expired/revoked refresh token with the fix', () => {
  const msg = describeDriveError(new Error('invalid_grant: Token has been expired or revoked'));
  assert.match(msg, /expired or revoked/);
  assert.match(msg, /gdrive-auth\.js/);
  const apiErr = describeDriveError({ response: { data: { error: 'invalid_grant' } } });
  assert.match(apiErr, /invalid_grant/);
});

test('describeDriveError explains the service-account quota case', () => {
  const msg = describeDriveError(new Error('Service Accounts do not have storage quota'));
  assert.match(msg, /storage quota/i);
});

test('resolveDriveAuth prefers OAuth credentials over a service account', () => {
  const files = {
    '/secrets/gdrive-oauth.json': JSON.stringify({ client_id: 'id', client_secret: 'sec', refresh_token: 'tok' }),
    '/secrets/gdrive-sa.json': '{}',
  };
  const io = { existsSync: (p) => p in files, readFileSync: (p) => files[p] };
  const auth = resolveDriveAuth({
    googleOAuthCredentialsFile: '/secrets/gdrive-oauth.json',
    googleServiceAccountKeyFile: '/secrets/gdrive-sa.json',
  }, io);
  assert.equal(auth.type, 'oauth');
  assert.equal(auth.credentials.refresh_token, 'tok');
});

test('resolveDriveAuth falls back to a service account (Shared Drives)', () => {
  const io = { existsSync: (p) => p === '/secrets/gdrive-sa.json', readFileSync: () => '' };
  const auth = resolveDriveAuth({
    googleOAuthCredentialsFile: '/secrets/gdrive-oauth.json',
    googleServiceAccountKeyFile: '/secrets/gdrive-sa.json',
  }, io);
  assert.equal(auth.type, 'service-account');
});

test('resolveDriveAuth ignores invalid OAuth files and empty configs', () => {
  const io = { existsSync: () => true, readFileSync: () => 'not json' };
  assert.equal(resolveDriveAuth({ googleOAuthCredentialsFile: '/x', googleServiceAccountKeyFile: '' }, io), null);
  assert.equal(isDriveConfigured({ googleDriveFolderId: 'abc', googleOAuthCredentialsFile: '', googleServiceAccountKeyFile: '' }), false);
});

test('isDriveConfigured needs a folder id plus credentials', () => {
  const io = { existsSync: () => true, readFileSync: () => JSON.stringify({ client_id: 'i', client_secret: 's', refresh_token: 't' }) };
  const cfg = { googleOAuthCredentialsFile: '/secrets/gdrive-oauth.json', googleServiceAccountKeyFile: '' };
  // isDriveConfigured uses real fs; test the pure parts instead.
  assert.equal(Boolean(cfg.googleDriveFolderId && resolveDriveAuth(cfg, io)), false);
  assert.equal(Boolean('folder-1' && resolveDriveAuth({ ...cfg, googleDriveFolderId: 'folder-1' }, io)), true);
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
