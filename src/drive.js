'use strict';

const fs = require('fs');
const path = require('path');

/** Google Drive upload (service account). One folder per job under the
 * configured parent folder; files stay private to the account owner —
 * the links we return open only for people the folder is shared with. */

function isDriveConfigured(config) {
  return Boolean(config.googleDriveFolderId && config.googleServiceAccountKeyFile);
}

function createDriveClient(config) {
  const { google } = require('googleapis');
  const auth = new google.auth.GoogleAuth({
    keyFile: config.googleServiceAccountKeyFile,
    scopes: ['https://www.googleapis.com/auth/drive.file'],
  });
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

module.exports = { isDriveConfigured, createDriveClient, uploadToDrive };
