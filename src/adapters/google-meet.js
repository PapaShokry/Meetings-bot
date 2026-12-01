'use strict';

/** Google Meet adapter (beta). Selectors follow Meet's current web UI; Meet
 * changes its markup often and may require the bot's Google account for some
 * meetings. Override any selector list via env vars as with the FCC adapter. */

const { clickFirstVisible, waitForAny, muteSelf } = require('./base');

const SEL = {
  nameInputs: ['input[aria-label*="name" i]', 'input[placeholder*="name" i]'],
  joinButtons: ['button:has-text("Ask to join")', 'button:has-text("Join now")', 'span:has-text("Ask to join")'],
  inMeetingIndicators: ['[data-participant-id]', 'button[aria-label*="Leave call" i]', '[aria-label*="participants" i]'],
  lobbyIndicators: [':has-text("Asking to join")', ':has-text("waiting to be let in")', ':has-text("asking to join")'],
  endedIndicators: [':has-text("You left the meeting")', ':has-text("Return to home screen")', ':has-text("The meeting ended")'],
  participantCount: ['[aria-label*="participant" i] [class*="count" i]', 'div[aria-label$="participants"]'],
  leaveButtons: ['button[aria-label*="Leave call" i]', 'button[aria-label*="Hang up" i]'],
  muteButtons: ['button[aria-label*="microphone" i][data-is-muted="false"]', 'button[aria-label*="Turn off microphone" i]'],
  cameraButtons: ['button[aria-label*="camera" i][data-is-muted="false"]', 'button[aria-label*="Turn off camera" i]'],
};

async function join(session, params) {
  const { page } = session;
  await page.goto(params.meeting_url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const nameSel = await waitForAny(page, SEL.nameInputs, { timeoutMs: 15000 });
  if (nameSel) await page.fill(nameSel, params.bot_name);
  await muteSelf(page, [...SEL.muteButtons, ...SEL.cameraButtons]);
  await clickFirstVisible(page, SEL.joinButtons, { timeoutMs: 15000 });
}

async function isInLobby(session) {
  return (await waitForAny(session.page, SEL.lobbyIndicators, { timeoutMs: 1000 })) !== null;
}

async function isInMeeting(session) {
  return (await waitForAny(session.page, SEL.inMeetingIndicators, { timeoutMs: 1000 })) !== null;
}

async function isEnded(session) {
  if (session.page.isClosed()) return true;
  return (await waitForAny(session.page, SEL.endedIndicators, { timeoutMs: 1000 })) !== null;
}

async function participantCount(session) {
  for (const selector of SEL.participantCount) {
    try {
      const el = session.page.locator(selector).first();
      if (await el.isVisible({ timeout: 500 })) {
        const label = (await el.getAttribute('aria-label')) || (await el.innerText());
        const m = label.match(/\d+/);
        if (m) return Number.parseInt(m[0], 10);
      }
    } catch { /* try next */ }
  }
  return null;
}

async function leave(session) {
  try {
    await clickFirstVisible(session.page, SEL.leaveButtons, { timeoutMs: 3000 });
  } catch { /* closing the browser also leaves the meeting */ }
}

module.exports = {
  platform: 'google-meet',
  join, isInLobby, isInMeeting, isEnded, participantCount, leave,
};
