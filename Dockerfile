# Pinned to the official Playwright Noble image; package.json must pin the
# same playwright version (see spec section 7).
FROM mcr.microsoft.com/playwright:v1.64.1-noble

# ffmpeg (capture/remux/extract), PulseAudio (virtual audio sink), Xvfb deps
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg pulseaudio pulseaudio-utils dbus-x11 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# The image already ships the browser binaries under /ms-playwright; never
# download them again during npm install.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_ENV=production \
    # Keep the Node API process small on tiny VPSs
    NODE_OPTIONS=--max-old-space-size=256 \
    DISPLAY=:99

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY entrypoint.sh ./
COPY src ./src
RUN chmod +x entrypoint.sh

EXPOSE 3005

ENTRYPOINT ["./entrypoint.sh"]
