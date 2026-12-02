# Headless Linux VPS Meeting Recorder & Transcriber

A self-hosted, Dockerized meeting bot for a Linux VPS. It automatically joins **FreeConferenceCall.com** web meetings (with a beta Google Meet adapter and Zoom/Teams adapter stubs), records HD video and meeting audio through a virtual display and audio sink, generates timestamped transcripts, and delivers the results by webhook (n8n, Telegram, WhatsApp, or Email).

Built on the official Playwright Ubuntu Noble image (`mcr.microsoft.com/playwright:v1.64.1-noble`) with `--init` and `--ipc=host`, and [Speaches](https://github.com/speaches-ai/speaches) (`ghcr.io/speaches-ai/speaches:latest-cpu`) for local Faster-Whisper transcription.

## Features

- **Automated join** via headless Chromium (Playwright): fills the bot's display name/email, dismisses permission prompts, joins as a silent guest.
- **Auto-mute & camera off**: the browser gets a silent fake mic/camera and the adapter also clicks the in-call mute buttons; the bot never transmits.
- **Lobby handling**: polls for admission up to `LOBBY_TIMEOUT_MINUTES` (default 15), then aborts and notifies the webhook.
- **Smart auto-leave**: host ended the meeting, bot alone for `ALONE_TIMEOUT_MINUTES` (default 3), continuous silence for `SILENCE_TIMEOUT_MINUTES` (default 10), or the hard cap `MAX_DURATION_MINUTES` (default 180). Plus `POST /api/stop/:jobId` for manual stop.
- **Capture**: Xvfb virtual display (`1280x720` or `1920x1080`) + dedicated PulseAudio null sink, recorded by FFmpeg into a crash-safe `.mkv`, then remuxed to `.mp4` (H.264/AAC). A lightweight 16 kHz mono `.mp3` is extracted for transcription.
- **Transcription**: Speaches (local CPU/GPU), Groq, OpenAI Whisper, or Gemini. Outputs `.txt`, `.srt` (when the provider returns segment timestamps), and `.json`. English, Arabic, and mixed-language meetings supported.
- **Storage & retention**: local Docker volume, optional S3-compatible upload (R2/B2/MinIO) with public or pre-signed URLs, and automatic deletion of job folders older than `RETENTION_DAYS` (default 7).
- **Webhooks**: JSON status callbacks (`joining`, `recording`, `transcribing`, `completed`, `failed`, `stopped`) with retries.

## Quick start (VPS)

```bash
git clone https://github.com/PapaShokry/Meetings-bot.git
cd Meetings-bot
cp .env.example .env   # set API_SECRET_KEY and DEFAULT_WEBHOOK_URL
docker compose up -d --build
```

Transcription defaults to **off** (`TRANSCRIPTION_PROVIDER=none`): you get the video (with audio integrated) and can enable transcripts later. Cloud transcription (groq/openai/gemini) sends the audio to a third party — enable it only for meetings whose participants agreed; local Speaches keeps audio on the VPS (`docker compose --profile local-whisper up -d`, needs 2 GB+ extra RAM).

The API stays private: the app listens on the container interface (`HOST=0.0.0.0`), and the host publishes **127.0.0.1:3005 only**, so it is reachable from the VPS itself and from containers on the compose network (like n8n) — never from the public internet over plain HTTP. Every endpoint still requires the bearer token. Running without Docker? Set `HOST=127.0.0.1` in `.env`.

### Remote access (n8n on another host, etc.)

Put the API behind a TLS reverse proxy; do not expose the port directly. Example with Caddy on the same VPS:

```
recorder.yourdomain.com {
    reverse_proxy 127.0.0.1:3005
}
```

Point clients at `https://recorder.yourdomain.com` and keep the host port published on 127.0.0.1. The bearer token is the only authentication, and it must never travel over plain HTTP.

### Your first live test

Before recording anything real:

1. Create a **test room** of your own on FreeConferenceCall.com.
2. Have one or two people join who **know and agree** they are being recorded. Recording people without their consent may be illegal where they are.
3. Keep `TRANSCRIPTION_PROVIDER=local_speaches` (audio never leaves your VPS) and leave S3 unset, so the artifacts stay local and private in `./recordings/`.
4. Join with a transparent bot name (e.g. `bot_name: "Recording bot"`), run a short call, then check `video.mp4` and `transcript.txt`, and delete the test artifacts.
5. Only then move to real meetings — always announce the recording to every participant (see [docs/n8n-workflow.md](docs/n8n-workflow.md) for adding a notice step to automation).

Join a meeting (give it just a link; it records and delivers the record when the meeting finishes):

```bash
curl -X POST http://localhost:3005/api/join \
  -H "Authorization: Bearer $API_SECRET_KEY" \
  -H "Content-Type: application/json" \
  -d '{"meeting_url": "https://join.freeconferencecall.com/your-room-id"}'
```

### Watch links (auto-join recurring rooms)

Add links you want watched. Every `WATCH_INTERVAL_MINUTES` (default 30) the bot probes each link and, as soon as people are in and audio is playing, starts recording immediately. After the recording ends the link re-arms after `WATCH_REJOIN_COOLDOWN_MINUTES` (default 30), so it catches the next meeting in the same room. Only add links to rooms you are allowed to record.

```bash
curl -X POST http://localhost:3005/api/watch \
  -H "Authorization: Bearer $API_SECRET_KEY" \
  -H "Content-Type: application/json" \
  -d '{"meeting_url": "https://join.freeconferencecall.com/your-room-id"}'

curl -H "Authorization: Bearer $API_SECRET_KEY" http://localhost:3005/api/watch
curl -X DELETE -H "Authorization: Bearer $API_SECRET_KEY" http://localhost:3005/api/watch/<watch_id>
```

The list persists in `./data/watch-links.json`. Only add rooms where every participant has been told the room is watched and has agreed to recurring recording — watch mode re-records future meetings in the same room automatically, so one-time consent to a single call is not enough.

### Google Drive upload

When `GOOGLE_DRIVE_FOLDER_ID` is set, every finished meeting is uploaded to a per-job folder in Drive: `video.mp4` (video with the audio integrated), `audio.mp3`, `transcript.txt`, `transcript.srt`. The completion webhook then includes `drive_folder_url` / `drive_video_url`. Files stay private to whoever the Drive folder is shared with.

One-time setup (about 10 minutes). The default uses **your own Google account** via OAuth — this is what works with a normal (gmail) account. Per Google's docs, service accounts have no storage quota and can't own files, so a service account only works when the folder lives in a Workspace **Shared Drive** (see the option at the end).

1. In Google Cloud Console, create a project (or reuse one) and enable the **Google Drive API** (APIs & Services → Library).
2. Go to **APIs & Services → OAuth consent screen**: choose **External**, fill in any app name and your email, and add your own Gmail address as a **test user**. Then click **Publish app** (In production) on the same screen — important: apps left in *Testing* status issue refresh tokens that **expire after 7 days** (per Google's OAuth docs). Publishing does not require Google's verification for personal use; when you sign in you'll just get an "unverified app" warning you can click past.
3. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**, pick **Desktop app**, and download the JSON.
4. Save it as `secrets/gdrive-oauth-client.json` in the repo on any machine with Node (your own PC is fine), then run:
   ```bash
   npm install
   node scripts/gdrive-auth.js
   ```
   It prints a Google sign-in link; open it, allow access, and it writes `secrets/gdrive-oauth.json` (your refresh token, file mode 0600).
5. Copy `gdrive-oauth.json` to the VPS as `Meetings-bot/secrets/gdrive-oauth.json` (the compose file mounts `./secrets` read-only). Never paste it into chat or commit it.
6. In Google Drive, create a folder for the recordings and copy its ID from the URL (`drive.google.com/drive/folders/<ID>`) into `GOOGLE_DRIVE_FOLDER_ID` in `.env`. You own the files, so they count against your normal storage.
7. `docker compose up -d --build` — done. Every finished meeting uploads automatically and the webhook includes the Drive links.

The bot only gets the `drive.file` scope: it can see the files it created, nothing else in your Drive.

**Service account option (Workspace Shared Drives only):** if the folder lives in a Shared Drive, you can instead create a service account, download its JSON key to `secrets/gdrive-sa.json`, share the Shared Drive folder with the service account's email as **Editor**, and keep `GOOGLE_DRIVE_FOLDER_ID` set. Uploads into a personal My Drive folder fail with "Service accounts don't have storage quota" — use the OAuth steps above instead.

Check status / stop early:

```bash
curl -H "Authorization: Bearer $API_SECRET_KEY" http://localhost:3005/api/status/<job_id>
curl -X POST -H "Authorization: Bearer $API_SECRET_KEY" http://localhost:3005/api/stop/<job_id>
```

Recordings land in `./recordings/<job_id>/` (`video.mp4`, `audio.mp3`, `transcript.txt/.srt/.json`).

### VPS sizing

- Cloud transcription (Groq/OpenAI/Gemini): **2 GB RAM works** with the defaults below (see "Running on a 2 GB VPS"). 4 GB is comfortable.
- Local Speaches on CPU: 4 vCPU, 8 GB RAM, 40 GB SSD (needs 2 GB+ RAM on its own).
- Disk: roughly 150–300 MB per recorded hour at 720p/15fps/CRF 28.

### Running on a 2 GB VPS

The defaults are already tuned for a 2 GB VPS (720p/15fps capture, 2 ffmpeg threads, memory-saver Chromium flags, 256 MB Node heap cap, one recording at a time, `mem_limit: 1500m` in compose). What to do on top:

1. **Use cloud transcription** (`TRANSCRIPTION_PROVIDER=groq` — free tier — or `openai`/`gemini`). Local Speaches needs 2 GB+ by itself and only starts with `docker compose --profile local-whisper up -d`, so a plain `docker compose up -d` stays light.
2. **Add swap** if you have none (Chromium spikes matter more than steady use):
   ```bash
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
   sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```
3. **Save disk too**: set `DELETE_LOCAL_AFTER_UPLOAD=true` once Drive upload works — video/audio are removed locally after upload (transcripts stay).
4. Watch mode holds no browser between checks; it launches a probe, closes it, and only records when a meeting is live.

Measured peak memory (this repo's sandbox, low-RAM defaults; your VPS will differ):
- Node API server, idle: **~63 MB** (measured)
- ffmpeg, 720p/15fps x264 encode: **~159 MB** (measured)
- Chromium, headless blank page with the low-RAM flags: **~523 MB** (measured)
- Xvfb + PulseAudio + a real meeting page on top: **~150–350 MB** (estimate)

So a recording peaks at roughly **0.9–1.2 GB** (estimate) — fits a 2 GB VPS alongside n8n (~300–500 MB) as long as swap exists and only one recording runs (`MAX_CONCURRENT_JOBS=1`, the default).

## API

All endpoints require `Authorization: Bearer <API_SECRET_KEY>`.

### `POST /api/join`

```json
{
  "meeting_url": "https://join.freeconferencecall.com/your-room-id",
  "platform": "freeconferencecall",
  "bot_name": "Meeting Recorder",
  "bot_email": "recorder@yourdomain.com",
  "language": "auto",
  "max_duration_minutes": 120,
  "webhook_url": "https://n8n.yourdomain.com/webhook/meeting-done"
}
```

`platform` is optional and auto-detected from the URL (`freeconferencecall`, `google-meet`, `zoom`, `teams`; a bare room id means FreeConferenceCall). Returns `202` with `job_id`.

### `GET /api/status/:jobId`

Current state: `queued`, `joining`, `in_lobby`, `recording`, `transcribing`, `completed`, `failed`, or `stopped`, plus elapsed times, stop reason, error, and artifact paths when done.

### `POST /api/stop/:jobId`

Gracefully stops FFmpeg, closes the browser, and proceeds straight to transcription and webhook delivery.

### Completion webhook payload

```json
{
  "job_id": "job_20261202_103045_a1b2c3",
  "status": "completed",
  "platform": "freeconferencecall",
  "started_at": "2026-12-02T10:00:00Z",
  "ended_at": "2026-12-02T10:45:12Z",
  "duration_seconds": 2712,
  "stop_reason": "meeting_ended",
  "files": {
    "video_path": "/recordings/job_20261202_103045_a1b2c3/video.mp4",
    "audio_path": "/recordings/job_20261202_103045_a1b2c3/audio.mp3",
    "transcript_txt": "/recordings/job_20261202_103045_a1b2c3/transcript.txt",
    "transcript_srt": "/recordings/job_20261202_103045_a1b2c3/transcript.srt",
    "public_video_url": "https://r2.yourdomain.com/recordings/job_20261202_103045_a1b2c3/video.mp4"
  },
  "transcript_text": "Full transcribed text..."
}
```

## Configuration

See [.env.example](.env.example) for every variable. Highlights:

- `TRANSCRIPTION_PROVIDER`: `local_speaches` (default), `groq`, `openai`, `gemini`, or `none`.
- `GOOGLE_DRIVE_FOLDER_ID` + `GOOGLE_SERVICE_ACCOUNT_KEY_FILE`: Drive upload of every finished meeting (see above).
- `WATCH_INTERVAL_MINUTES` (default 30) / `WATCH_REJOIN_COOLDOWN_MINUTES` (default 30): watch-links probing and re-arm cadence.
- S3 upload activates when `S3_ENDPOINT` + `S3_BUCKET` are set (install the AWS SDK: `npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner`).
- Every FreeConferenceCall selector list can be overridden without a code change via env vars (`FCC_NAME_SELECTORS`, `FCC_JOIN_SELECTORS`, `FCC_IN_MEETING_SELECTORS`, `FCC_ENDED_SELECTORS`, ... — comma-separated). FCC changes its markup without notice; if a join starts failing, fix the selector in `.env` first.

## Architecture

```
meeting-recorder/
├── docker-compose.yml       # Recorder API + Speaches Whisper container
├── Dockerfile               # mcr.microsoft.com/playwright:v1.64.1-noble
├── entrypoint.sh            # Starts PulseAudio null sink, Xvfb, and the API
├── .env.example
├── package.json             # playwright pinned to the image version (1.64.1)
└── src/
    ├── server.js            # REST API & job queue manager
    ├── worker.js            # Join -> record -> transcribe -> deliver pipeline
    ├── recorder.js          # FFmpeg capture, crash-safe stop, remux, audio extract
    ├── transcriber.js       # Speaches / Groq / OpenAI / Gemini clients
    ├── storage.js           # Job dirs, retention cleanup, S3/R2 upload
    ├── drive.js             # Google Drive upload (service account)
    ├── watcher.js           # Watch-links: probe listed links, join when active
    ├── webhook.js           # Retry-enabled webhook dispatcher
    ├── jobs.js              # In-memory job queue (MAX_CONCURRENT_JOBS)
    ├── config.js            # Env configuration
    └── adapters/
        ├── base.js          # Browser launch, auto-leave decisions
        ├── freeconferencecall.js
        ├── google-meet.js   # Beta
        ├── zoom.js          # Stub
        └── teams.js         # Stub
```

## Testing

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
npm test
```

The suite covers: transcript formatting and the Speaches/OpenAI client, webhook retries and payload shape, retention cleanup and path safety, platform/selector helpers and the auto-leave decision logic, the REST API lifecycle (auth, join, status, stop, failure), and the real FFmpeg capture/remux/extract pipeline (uses lavfi test sources; needs ffmpeg installed).

What still needs a real meeting (can't be automated here): FreeConferenceCall's live join flow and in-call selectors, lobby/admission behavior, and participant-count detection. These are env-configurable so markup changes don't require a redeploy.

## Roadmap (per spec)

- **Phase 1 — Core capture** ✅ Dockerfile, entrypoint (Xvfb + PulseAudio), recorder pipeline with real ffmpeg tests.
- **Phase 2 — Smart lifecycle** ✅ lobby/ended/alone/silence triggers, crash-safe remux. FCC selectors best-effort until verified against a live meeting. Zoom/Teams adapters: stubs.
- **Phase 3 — Transcription** ✅ Speaches in docker-compose, `.txt`/`.srt`/`.json` outputs, cloud providers.
- **Phase 4 — n8n integration** ⏳ point n8n at `POST /api/join` (Google Calendar trigger) and receive the completion webhook. See [docs/n8n-workflow.md](docs/n8n-workflow.md).
