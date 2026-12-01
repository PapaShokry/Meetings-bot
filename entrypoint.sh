#!/usr/bin/env bash
# Starts PulseAudio (virtual audio sink), Xvfb (virtual display), then the API.
set -euo pipefail

export DISPLAY="${DISPLAY:-:99}"
DISPLAY_WIDTH="${DISPLAY_WIDTH:-1280}"
DISPLAY_HEIGHT="${DISPLAY_HEIGHT:-720}"
AUDIO_SINK="${AUDIO_SINK:-meeting_audio}"

# --- Virtual audio -----------------------------------------------------------
# A dedicated null sink: Chromium plays meeting audio into it, ffmpeg captures
# its monitor source. Nothing reaches a physical device (there is none).
pulseaudio --daemonize=yes --exit-idle-time=-1 --log-target=stderr || true
pactl load-module module-null-sink sink_name="${AUDIO_SINK}" \
  sink_properties=device.description="${AUDIO_SINK}" || true
pactl set-default-sink "${AUDIO_SINK}" || true

# --- Virtual display ---------------------------------------------------------
Xvfb "${DISPLAY}" -screen 0 "${DISPLAY_WIDTH}x${DISPLAY_HEIGHT}x24" &
XVFB_PID=$!

shutdown() {
  kill "${XVFB_PID}" 2>/dev/null || true
}
trap shutdown EXIT INT TERM

exec node src/server.js
