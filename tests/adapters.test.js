'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { detectPlatform, getAdapter } = require('../src/adapters');
const { extractRoomId, joinUrl } = require('../src/adapters/freeconferencecall');
const { decideStop } = require('../src/adapters/base');
const { parseSilenceLine, SilenceTracker } = require('../src/recorder');

test('detectPlatform recognizes the supported platforms and bare room ids', () => {
  assert.equal(detectPlatform('https://join.freeconferencecall.com/my-room'), 'freeconferencecall');
  assert.equal(detectPlatform('my-room'), 'freeconferencecall');
  assert.equal(detectPlatform('https://meet.google.com/abc-defg-hij'), 'google-meet');
  assert.equal(detectPlatform('https://zoom.us/j/123456'), 'zoom');
  assert.equal(detectPlatform('https://teams.microsoft.com/l/meetup-join/x'), 'teams');
  assert.equal(detectPlatform('https://example.com/nope'), null);
});

test('extractRoomId handles urls and bare ids, rejects junk', () => {
  assert.equal(extractRoomId('https://join.freeconferencecall.com/my-room'), 'my-room');
  assert.equal(extractRoomId('https://join.freeconferencecall.com/my-room?x=1'), 'my-room');
  assert.equal(extractRoomId('my-room'), 'my-room');
  assert.equal(joinUrl('my-room'), 'https://join.freeconferencecall.com/my-room');
  assert.throws(() => extractRoomId('https://evil.example.com/x'), /Cannot extract/);
});

test('decideStop covers every auto-leave trigger with correct precedence', () => {
  const base = {
    ended: false, participants: 3, aloneSinceMs: null, silenceExceeded: false,
    stopRequested: false, elapsedMinutes: 5, maxDurationMinutes: 180, aloneTimeoutMinutes: 3,
  };
  assert.equal(decideStop(base), null);
  assert.equal(decideStop({ ...base, ended: true }), 'meeting_ended');
  assert.equal(decideStop({ ...base, stopRequested: true }), 'manual_stop');
  assert.equal(decideStop({ ...base, elapsedMinutes: 180 }), 'max_duration');
  assert.equal(decideStop({ ...base, silenceExceeded: true }), 'silence_timeout');
  const longAlone = Date.now() - 4 * 60 * 1000;
  assert.equal(decideStop({ ...base, participants: 1, aloneSinceMs: longAlone }), 'alone_timeout');
  assert.equal(decideStop({ ...base, participants: 1, aloneSinceMs: Date.now() }), null);
  // Manual stop wins over everything else.
  assert.equal(decideStop({ ...base, stopRequested: true, ended: true }), 'manual_stop');
});

test('parseSilenceLine reads silencedetect output', () => {
  assert.deepEqual(parseSilenceLine('[silencedetect] silence_start: 12.34'), { type: 'start', at: 12.34 });
  assert.deepEqual(
    parseSilenceLine('[silencedetect] silence_end: 20.5 | silence_duration: 8.16'),
    { type: 'end', at: 20.5, duration: 8.16 },
  );
  assert.equal(parseSilenceLine('frame=  100'), null);
});

test('SilenceTracker fires once after the continuous-silence limit', () => {
  const tracker = new SilenceTracker(60);
  const t0 = Date.now();
  tracker.onEvent({ type: 'start', at: 0 }, t0);
  assert.equal(tracker.check(t0 + 30 * 1000), false);
  assert.equal(tracker.check(t0 + 61 * 1000), true);
  assert.equal(tracker.check(t0 + 62 * 1000), false); // fires once
});

test('SilenceTracker resets when sound returns', () => {
  const tracker = new SilenceTracker(60);
  const t0 = Date.now();
  tracker.onEvent({ type: 'start', at: 0 }, t0);
  tracker.onEvent({ type: 'end', at: 30, duration: 30 }, t0 + 30 * 1000);
  assert.equal(tracker.check(t0 + 90 * 1000), false);
});

test('buildCaptureArgs caps threads and defaults to 15 fps', () => {
  const { buildCaptureArgs } = require('../src/recorder');
  const args = buildCaptureArgs({ outputPath: '/tmp/o.mkv' });
  assert.match(args.join(' '), /-framerate 15 /);
  assert.match(args.join(' '), /-threads 2 /);
  const args4 = buildCaptureArgs({ outputPath: '/tmp/o.mkv', threads: 4 });
  assert.match(args4.join(' '), /-threads 4 /);
});

test('getAdapter returns adapters and rejects unknown platforms', () => {
  assert.equal(getAdapter('freeconferencecall').platform, 'freeconferencecall');
  assert.throws(() => getAdapter('webex'), /Unknown platform/);
});
