'use strict';

/** FreeConferenceCall.com adapter.
 *
 * NOTE: FCC's web UI markup changes without notice and has no stable public
 * API. The selectors below are best-effort candidates covering the known join
 * flow variants; every list can be overridden through the matching env var
 * (comma-separated) without a code change, and the worker falls back to the
 * generic "joined when we can see the in-call UI" heuristic.
 */

const { clickFirstVisible, waitForAny, muteSelf } = require('./base');

function envSelectors(env, name, fallback) {
  const raw = env[name];
  if (!raw) return fallback;
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

const DEFAULTS = {
  nameInputs: ['input#name', 'input[name="name"]', 'input[placeholder*="name" i]', 'input[aria-label*="name" i]'],
  emailInputs: ['input#email', 'input[name="email"]', 'input[type="email"]', 'input[placeholder*="email" i]'],
  joinButtons: [
    'button#join', 'button:has-text("Join")', 'button:has-text("Join meeting")',
    'a:has-text("Join")', '[role="button"]:has-text("Join")',
  ],
  // Anything that only exists inside the call UI.
  inMeetingIndicators: [
    '[class*="participant" i]', '[id*="participant" i]', '[class*="meeting-controls" i]',
    'button[aria-label*="leave" i]', '[class*="toolbar" i]',
  ],
  lobbyIndicators: [
    ':has-text("waiting for the host")', ':has-text("please wait")', ':has-text("lobby")',
    ':has-text("meeting has not started")',
  ],
  endedIndicators: [
    ':has-text("meeting has ended")', ':has-text("meeting ended")', ':has-text("has left the meeting")',
    ':has-text("thank you for using")',
  ],
  participantCount: ['[class*="participant-count" i]', '[id*="participant-count" i]', '[aria-label*="participant" i]'],
  leaveButtons: ['button[aria-label*="leave" i]', 'button:has-text("Leave")', '[class*="leave" i] button'],
  muteButtons: ['button[aria-label*="mute" i]', '[class*="mute" i] button', 'button[aria-label*="microphone" i]'],
  cameraButtons: ['button[aria-label*="camera" i]', 'button[aria-label*="video" i]', '[class*="video" i] button'],
};

function selectors(env = process.env) {
  return {
    nameInputs: envSelectors(env, 'FCC_NAME_SELECTORS', DEFAULTS.nameInputs),
    emailInputs: envSelectors(env, 'FCC_EMAIL_SELECTORS', DEFAULTS.emailInputs),
    joinButtons: envSelectors(env, 'FCC_JOIN_SELECTORS', DEFAULTS.joinButtons),
    inMeetingIndicators: envSelectors(env, 'FCC_IN_MEETING_SELECTORS', DEFAULTS.inMeetingIndicators),
    lobbyIndicators: envSelectors(env, 'FCC_LOBBY_SELECTORS', DEFAULTS.lobbyIndicators),
    endedIndicators: envSelectors(env, 'FCC_ENDED_SELECTORS', DEFAULTS.endedIndicators),
    participantCount: envSelectors(env, 'FCC_PARTICIPANT_SELECTORS', DEFAULTS.participantCount),
    leaveButtons: envSelectors(env, 'FCC_LEAVE_SELECTORS', DEFAULTS.leaveButtons),
    muteButtons: envSelectors(env, 'FCC_MUTE_SELECTORS', DEFAULTS.muteButtons),
    cameraButtons: envSelectors(env, 'FCC_CAMERA_SELECTORS', DEFAULTS.cameraButtons),
  };
}

/** Accepts a full join URL or a bare room id; returns the room id. */
function extractRoomId(meetingUrl) {
  const m = String(meetingUrl).match(/join\.freeconferencecall\.com\/(?:join\/)?([^/?#]+)/i);
  if (m) return decodeURIComponent(m[1]);
  if (/^[a-z0-9][a-z0-9._-]*$/i.test(String(meetingUrl).trim())) return meetingUrl.trim();
  throw new Error(`Cannot extract a FreeConferenceCall room id from: ${meetingUrl}`);
}

function joinUrl(meetingUrl) {
  return `https://join.freeconferencecall.com/${extractRoomId(meetingUrl)}`;
}

async function join(session, params, config) {
  const { page } = session;
  const sel = selectors();
  await page.goto(joinUrl(params.meeting_url), { waitUntil: 'domcontentloaded', timeout: 60000 });

  // Fill the guest name (and email when asked), then join.
  const nameSel = await waitForAny(page, sel.nameInputs, { timeoutMs: 15000 });
  if (nameSel) {
    await page.fill(nameSel, params.bot_name);
    const emailSel = await waitForAny(page, sel.emailInputs, { timeoutMs: 3000 });
    if (emailSel && params.bot_email) await page.fill(emailSel, params.bot_email);
    await clickFirstVisible(page, sel.joinButtons, { timeoutMs: 10000 });
  }

  // Ensure mic/camera are off once the in-call UI shows.
  await muteSelf(page, [...sel.muteButtons, ...sel.cameraButtons]);
}

async function isInLobby(session) {
  const sel = selectors();
  return (await waitForAny(session.page, sel.lobbyIndicators, { timeoutMs: 1000 })) !== null;
}

async function isInMeeting(session) {
  const sel = selectors();
  return (await waitForAny(session.page, sel.inMeetingIndicators, { timeoutMs: 1000 })) !== null;
}

async function isEnded(session) {
  const sel = selectors();
  if ((await waitForAny(session.page, sel.endedIndicators, { timeoutMs: 1000 })) !== null) return true;
  return session.page.isClosed();
}

/** Returns the visible participant count, or null when it cannot be read. */
async function participantCount(session) {
  const sel = selectors();
  for (const selector of sel.participantCount) {
    try {
      const el = session.page.locator(selector).first();
      if (await el.isVisible({ timeout: 500 })) {
        const text = await el.innerText();
        const m = text.match(/\d+/);
        if (m) return Number.parseInt(m[0], 10);
      }
    } catch { /* try next */ }
  }
  return null;
}

async function leave(session) {
  const sel = selectors();
  try {
    await clickFirstVisible(session.page, sel.leaveButtons, { timeoutMs: 3000 });
  } catch { /* closing the browser also leaves the meeting */ }
}

module.exports = {
  platform: 'freeconferencecall',
  extractRoomId, joinUrl, selectors,
  join, isInLobby, isInMeeting, isEnded, participantCount, leave,
};
