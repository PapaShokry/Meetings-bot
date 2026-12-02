'use strict';

const fs = require('fs');
const path = require('path');

/** Google Drive upload. One folder per job under the configured parent
 * folder; files stay private to whoever the parent folder is shared with.
 *
 * Auth (in order of preference):
 *  1. OAuth 2.0 user credentials (default): a stored refresh token created
 *     once by scripts/gdrive-auth.js. Required for personal Google accounts —
 *     per Google's docs, service accounts have no storage quota and can't own
 *     files, so SA uploads only work into Workspace Shared Drives.
 *  2. Service account key (option for Workspace Shared Drives).
 */

function resolveDriveAuth(config, { existsSync = fs.existsSync, readFileSync = fs.readFileSync } = {}) {
  const oauthFile = config.googleOAuthCredentialsFile;
  if (oauthFile && existsSync(oauthFile)) {
    try {
      const creds = JSON.parse(readFileSync(oauthFile, 'utf8'));
      if (creds.refresh_token && creds.client_id && creds.client_secret) {
        return { type: 'oauth', credentials: creds };
      }
    } catch { /* fall through to service account */ }
  }
  if (config.googleServiceAccountKeyFile && existsSync(config.googleServiceAccountKeyFile)) {
    return { type: 'service-account', keyFile: config.googleServiceAccountKeyFile };
  }
  return null;
}

function isDriveConfigured(config) {
  return Boolean(config.googleDriveFolderId && resolveDriveAuth(config));
}

function createDriveClient(config) {
  const { google } = require('googleapis');
  const choice = resolveDriveAuth(config);
  if (!choice) {
    throw new Error('Drive is not configured: run scripts/gdrive-auth.js for OAuth, or provide a service account key (Workspace Shared Drives only).');
  }
  let auth;
  if (choice.type === 'oauth') {
    auth = new google.auth.OAuth2(choice.credentials.client_id, choice.credentials.client_secret);
    auth.setCredentials({ refresh_token: choice.credentials.refresh_token });
  } else {
    auth = new google.auth.GoogleAuth({
      keyFile: choice.keyFile,
      scopes: ['https://www.googleapis.com/auth/drive.file'],
    });
  }
  return google.drive({ version: 'v3', auth });
}

const UPLOADS = [
  ['videoPath', 'video.mp4', 'video/mp4'],
  ['audioPath', 'audio.mp3', 'audio/mpeg'],
  ['transcriptTxt', 'transcript.txt', 'text/plain'],
  ['transcriptSrt', 'transcript.srt', 'application/x-subrip'],
];

async function uploadToDrive(jobId, files, config, { client } = {}) {
  const drive = client || createDriveClient(config);

  const folder = await drive.files.create({
    requestBody: {
      name: jobId,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [config.googleDriveFolderId],
    },
    fields: 'id, webViewLink',
  });
  const folderId = folder.data.id;
  const out = { driveFolderUrl: folder.data.webViewLink || `https://drive.google.com/drive/folders/${folderId}` };

  for (const [key, name, mimeType] of UPLOADS) {
    const localPath = files[key];
    if (!localPath || !fs.existsSync(localPath)) continue;
    const res = await drive.files.create({
      requestBody: { name, parents: [folderId] },
      media: { mimeType, body: fs.createReadStream(localPath) },
      fields: 'id, webViewLink',
    });
    out[key] = { id: res.data.id, url: res.data.webViewLink };
  }
  return out;
}

module.exports = { resolveDriveAuth, isDriveConfigured, createDriveClient, uploadToDrive };
