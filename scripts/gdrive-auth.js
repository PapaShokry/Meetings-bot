#!/usr/bin/env node
'use strict';

/** One-time Google OAuth setup for Drive upload (personal Google accounts).
 *
 *   node scripts/gdrive-auth.js
 *
 * Reads an OAuth Desktop client JSON (client_id + client_secret), starts a
 * loopback server on 127.0.0.1, prints the consent URL, waits for Google's
 * redirect, exchanges the code for a refresh token, and writes
 * secrets/gdrive-oauth.json. Run it on any machine with a browser (your own
 * PC is fine), then copy the output file to the VPS.
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const readline = require('readline');

const CLIENT_FILE = process.env.GOOGLE_OAUTH_CLIENT_FILE || path.join(__dirname, '..', 'secrets', 'gdrive-oauth-client.json');
const OUT_FILE = process.env.GOOGLE_OAUTH_CREDENTIALS_FILE || path.join(__dirname, '..', 'secrets', 'gdrive-oauth.json');
const SCOPE = 'https://www.googleapis.com/auth/drive.file';

function buildAuthUrl({ client_id, redirect_uri, scope = SCOPE }) {
  const params = new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: 'code',
    scope,
    access_type: 'offline',
    prompt: 'consent', // forces a refresh token every time
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

function saveCredentials(outFile, { client_id, client_secret, refresh_token }) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify({ client_id, client_secret, refresh_token }, null, 2), { mode: 0o600 });
  return outFile;
}

function waitForCode(server) {
  return new Promise((resolve, reject) => {
    server.on('request', (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<h3>Done - you can close this tab and go back to the terminal.</h3>');
      if (code) resolve(code);
      else reject(new Error(error || 'no code in redirect'));
    });
    server.on('error', reject);
  });
}

async function main() {
  const { google } = require('googleapis');
  const clientJson = JSON.parse(fs.readFileSync(CLIENT_FILE, 'utf8'));
  const { client_id, client_secret } = clientJson.installed || clientJson.web || clientJson;

  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const redirect_uri = `http://127.0.0.1:${port}`;

  const authUrl = buildAuthUrl({ client_id, redirect_uri });
  console.log('\n1. Open this URL in your browser and allow access (use the Google account that owns the Drive folder):\n');
  console.log(authUrl);
  console.log('\n2. Waiting for Google to redirect back here...');

  let code;
  try {
    code = await Promise.race([
      waitForCode(server),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timed out waiting for the redirect')), 5 * 60 * 1000)),
    ]);
  } catch (err) {
    // Fallback: the browser was on another machine. Ask for the code manually.
    console.log(`\nNo redirect arrived (${err.message}). If you authorized on another machine, paste the full redirect URL or just the code:`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((resolve) => rl.question('> ', resolve));
    rl.close();
    const m = answer.match(/[?&]code=([^&]+)/);
    code = m ? decodeURIComponent(m[1]) : answer.trim();
  } finally {
    server.close();
  }

  const oauth2 = new google.auth.OAuth2(client_id, client_secret, redirect_uri);
  const { tokens } = await oauth2.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error('Google did not return a refresh token. Delete the OAuth client, create a new one, and try again (prompt=consent is already set).');
  }
  const out = saveCredentials(OUT_FILE, { client_id, client_secret, refresh_token: tokens.refresh_token });
  console.log(`\nSaved ${out}`);
  console.log('Copy this file to the VPS as Meetings-bot/secrets/gdrive-oauth.json and set GOOGLE_DRIVE_FOLDER_ID in .env.');
}

if (require.main === module) {
  main().catch((err) => { console.error(`\nFailed: ${err.message}`); process.exit(1); });
}

module.exports = { buildAuthUrl, saveCredentials, SCOPE };
