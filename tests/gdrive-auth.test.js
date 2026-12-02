'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { buildAuthUrl, saveCredentials, SCOPE } = require('../scripts/gdrive-auth');

test('buildAuthUrl asks for offline access with consent prompt and drive.file scope', () => {
  const url = new URL(buildAuthUrl({ client_id: 'cid', redirect_uri: 'http://127.0.0.1:1234' }));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), 'cid');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:1234');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  assert.equal(url.searchParams.get('scope'), SCOPE);
  assert.equal(SCOPE, 'https://www.googleapis.com/auth/drive.file');
});

test('saveCredentials writes the refresh token file with owner-only permissions', () => {
  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-')), 'secrets', 'gdrive-oauth.json');
  saveCredentials(outFile, { client_id: 'cid', client_secret: 'sec', refresh_token: 'tok' });
  const saved = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.deepEqual(saved, { client_id: 'cid', client_secret: 'sec', refresh_token: 'tok' });
  assert.equal(fs.statSync(outFile).mode & 0o777, 0o600);
  fs.rmSync(path.dirname(outFile), { recursive: true, force: true });
});
