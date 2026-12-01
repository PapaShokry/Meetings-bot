'use strict';

/** Microsoft Teams adapter (placeholder). Teams guest join usually works in
 * Chromium, but its selectors change frequently. This stub keeps the adapter
 * contract explicit and fails with a clear error until implemented. */

const unsupported = () => {
  throw new Error('The Teams adapter is not implemented yet. Track roadmap Phase 2+ in README.md, or contribute selectors in src/adapters/teams.js.');
};

module.exports = {
  platform: 'teams',
  join: unsupported,
  isInLobby: unsupported,
  isInMeeting: unsupported,
  isEnded: unsupported,
  participantCount: unsupported,
  leave: unsupported,
};
