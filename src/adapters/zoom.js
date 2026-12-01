'use strict';

/** Zoom adapter (placeholder). Zoom's web client aggressively blocks headless
 * automation; the supported path is usually the native client or Zoom's SDK.
 * This stub keeps the adapter contract explicit and fails with a clear error
 * instead of a half-working join. */

const unsupported = () => {
  throw new Error('The Zoom adapter is not implemented yet. Track roadmap Phase 2+ in README.md, or contribute selectors in src/adapters/zoom.js.');
};

module.exports = {
  platform: 'zoom',
  join: unsupported,
  isInLobby: unsupported,
  isInMeeting: unsupported,
  isEnded: unsupported,
  participantCount: unsupported,
  leave: unsupported,
};
