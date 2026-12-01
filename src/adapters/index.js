'use strict';

const freeconferencecall = require('./freeconferencecall');
const googleMeet = require('./google-meet');
const zoom = require('./zoom');
const teams = require('./teams');

const ADAPTERS = {
  freeconferencecall,
  'google-meet': googleMeet,
  zoom,
  teams,
};

/** Detect the meeting platform from a URL. Returns null when unknown. */
function detectPlatform(meetingUrl) {
  const url = String(meetingUrl || '').toLowerCase();
  if (url.includes('freeconferencecall.com')) return 'freeconferencecall';
  if (url.includes('meet.google.com')) return 'google-meet';
  if (url.includes('zoom.us') || url.includes('zoomgov.com')) return 'zoom';
  if (url.includes('teams.microsoft.com') || url.includes('teams.live.com')) return 'teams';
  // A bare room id is FreeConferenceCall.
  if (/^[a-z0-9][a-z0-9._-]*$/i.test(String(meetingUrl || '').trim())) return 'freeconferencecall';
  return null;
}

function getAdapter(platform) {
  const adapter = ADAPTERS[platform];
  if (!adapter) {
    throw new Error(`Unknown platform "${platform}". Supported: ${Object.keys(ADAPTERS).join(', ')}`);
  }
  return adapter;
}

module.exports = { getAdapter, detectPlatform, ADAPTERS };
