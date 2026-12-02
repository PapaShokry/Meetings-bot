'use strict';

/** Central configuration: every knob comes from the environment, with the
 * defaults from MEETING_RECORDER_SPEC.md. `loadConfig` takes an env object so
 * tests can inject values. */

function envInt(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) throw new Error(`Environment variable ${name} must be an integer, got "${raw}"`);
  return n;
}

function loadConfig(env = process.env) {
  return {
    // Server & security
    port: envInt(env, 'PORT', 3005),
    // Inside Docker the app must bind the container interface so the
    // host's loopback-only port publish can reach it (the host-side mapping
    // is what keeps it private). Running bare-metal? Set HOST=127.0.0.1.
    host: env.HOST || '0.0.0.0',
    apiSecretKey: env.API_SECRET_KEY || '',
    maxConcurrentJobs: envInt(env, 'MAX_CONCURRENT_JOBS', 1),

    // Display & video (defaults tuned for small VPSs; raise on bigger ones)
    display: env.DISPLAY || ':99',
    displayWidth: envInt(env, 'DISPLAY_WIDTH', 1280),
    displayHeight: envInt(env, 'DISPLAY_HEIGHT', 720),
    videoFps: envInt(env, 'VIDEO_FPS', 15),
    ffmpegPreset: env.FFMPEG_PRESET || 'veryfast',
    ffmpegCrf: envInt(env, 'FFMPEG_CRF', 28),
    ffmpegThreads: envInt(env, 'FFMPEG_THREADS', 2),
    audioSink: env.AUDIO_SINK || 'meeting_audio',

    // Bot defaults (keep the name transparent: participants must know it records)
    defaultBotName: env.DEFAULT_BOT_NAME || 'Recording bot',
    defaultBotEmail: env.DEFAULT_BOT_EMAIL || '',
    lobbyTimeoutMinutes: envInt(env, 'LOBBY_TIMEOUT_MINUTES', 15),
    aloneTimeoutMinutes: envInt(env, 'ALONE_TIMEOUT_MINUTES', 3),
    silenceTimeoutMinutes: envInt(env, 'SILENCE_TIMEOUT_MINUTES', 10),
    maxDurationMinutes: envInt(env, 'MAX_DURATION_MINUTES', 180),

    // Transcription (off unless explicitly enabled; cloud sends audio out)
    transcriptionProvider: env.TRANSCRIPTION_PROVIDER || 'none',
    speachesUrl: env.SPEACHES_URL || 'http://speaches:8000/v1/audio/transcriptions',
    whisperModel: env.WHISPER_MODEL || 'Systran/faster-whisper-small',
    groqApiKey: env.GROQ_API_KEY || '',
    openaiApiKey: env.OPENAI_API_KEY || '',
    geminiApiKey: env.GEMINI_API_KEY || '',

    // Storage & retention
    recordingsDir: env.RECORDINGS_DIR || '/recordings',
    retentionDays: envInt(env, 'RETENTION_DAYS', 7),
    // Delete the local video/audio once uploaded (Drive or S3). Saves disk on
    // small VPSs; transcripts stay local either way.
    deleteLocalAfterUpload: env.DELETE_LOCAL_AFTER_UPLOAD === 'true',
    retentionSweepMinutes: envInt(env, 'RETENTION_SWEEP_MINUTES', 60),
    s3Endpoint: env.S3_ENDPOINT || '',
    s3Bucket: env.S3_BUCKET || '',
    s3Region: env.S3_REGION || 'auto',
    s3AccessKeyId: env.S3_ACCESS_KEY_ID || '',
    s3SecretAccessKey: env.S3_SECRET_ACCESS_KEY || '',
    s3PublicBaseUrl: env.S3_PUBLIC_BASE_URL || '',

    // Webhooks
    defaultWebhookUrl: env.DEFAULT_WEBHOOK_URL || '',
    webhookRetries: envInt(env, 'WEBHOOK_RETRIES', 3),

    // Google Drive upload. Default: OAuth user credentials created once by
    // scripts/gdrive-auth.js. Service account: Workspace Shared Drives only.
    googleDriveFolderId: env.GOOGLE_DRIVE_FOLDER_ID || '',
    googleOAuthCredentialsFile: env.GOOGLE_OAUTH_CREDENTIALS_FILE || '/secrets/gdrive-oauth.json',
    googleServiceAccountKeyFile: env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE || '/secrets/gdrive-sa.json',

    // Watch-links mode: poll listed links, join when a meeting is active
    watchIntervalMinutes: envInt(env, 'WATCH_INTERVAL_MINUTES', 30),
    watchRejoinCooldownMinutes: envInt(env, 'WATCH_REJOIN_COOLDOWN_MINUTES', 30),
    watchStoreFile: env.WATCH_STORE_FILE || '/data/watch-links.json',
    watchAudioProbeSeconds: envInt(env, 'WATCH_AUDIO_PROBE_SECONDS', 10),

    // Silence detection
    silenceThresholdDb: envInt(env, 'SILENCE_THRESHOLD_DB', -35),
    silenceMinEventSeconds: envInt(env, 'SILENCE_MIN_EVENT_SECONDS', 5),

    ffmpegBin: env.FFMPEG_BIN || 'ffmpeg',
  };
}

module.exports = { loadConfig, envInt };
