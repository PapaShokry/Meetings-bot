'use strict';

/** Shared browser launch + join/leave logic used by all platform adapters. */

const CHROMIUM_ARGS = [
  // Auto-accept media permission prompts and feed a silent fake mic/camera,
  // so the bot can join audio-enabled meetings without a real device.
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  // Memory savers for small VPSs:
  '--disable-gpu',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-sync',
  '--disable-translate',
  '--metrics-recording-only',
  '--no-first-run',
  '--js-flags=--max-old-space-size=256',
  // Chromium output goes to the PulseAudio default sink (the null sink the
  // entrypoint creates), so the bot never makes sound on the host.
];

async function launchBrowser(config) {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: false, args: CHROMIUM_ARGS });
  const context = await browser.newContext({
    viewport: { width: config.displayWidth, height: config.displayHeight },
    locale: 'en-US',
  });
  const page = await context.newPage();
  return { browser, context, page };
}

/** Click the first selector that becomes visible; returns the one used. */
async function clickFirstVisible(page, selectors, { timeoutMs = 10000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    for (const selector of selectors) {
      try {
        const el = page.locator(selector).first();
        if (await el.isVisible({ timeout: 500 })) {
          await el.click({ timeout: 2000 });
          return selector;
        }
      } catch (err) { lastError = err; }
    }
    await page.waitForTimeout(500);
  }
  throw lastError || new Error(`None of these selectors became clickable: ${selectors.join(', ')}`);
}

/** Wait until any selector matches; returns the matched selector or null. */
async function waitForAny(page, selectors, { timeoutMs = 30000 } = {}) {
  for (const selector of selectors) {
    try {
      await page.waitForSelector(selector, { state: 'visible', timeout: timeoutMs });
      return selector;
    } catch { /* try next */ }
  }
  return null;
}

/** Best-effort: make sure the bot's mic and camera are off in the meeting UI. */
async function muteSelf(page, muteSelectors) {
  for (const selector of muteSelectors) {
    try {
      const el = page.locator(selector).first();
      if (await el.isVisible({ timeout: 1500 })) await el.click({ timeout: 1500 });
    } catch { /* best effort */ }
  }
}

/** Pure auto-leave decision, unit-tested.
 * state: { ended, participants, aloneSinceMs (null if not alone), silenceExceeded,
 *          stopRequested, elapsedMinutes, maxDurationMinutes, aloneTimeoutMinutes }
 * Returns a stop reason string or null. */
function decideStop(state) {
  if (state.stopRequested) return 'manual_stop';
  if (state.ended) return 'meeting_ended';
  if (state.elapsedMinutes >= state.maxDurationMinutes) return 'max_duration';
  if (state.silenceExceeded) return 'silence_timeout';
  if (state.aloneSinceMs !== null && state.aloneSinceMs !== undefined) {
    if (Date.now() - state.aloneSinceMs >= state.aloneTimeoutMinutes * 60 * 1000) return 'alone_timeout';
  }
  return null;
}

module.exports = { launchBrowser, clickFirstVisible, waitForAny, muteSelf, decideStop };
