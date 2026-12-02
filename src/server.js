'use strict';

const express = require('express');
const { loadConfig } = require('./config');
const { JobManager } = require('./jobs');
const { runMeetingJob } = require('./worker');
const { detectPlatform, getAdapter } = require('./adapters');
const { startRetentionLoop } = require('./storage');
const { WatchManager } = require('./watcher');

function createApp({ config, jobManager, watcher }) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.get('/healthz', (req, res) => res.json({ ok: true, uptime_seconds: Math.round(process.uptime()) }));

  // Every /api endpoint requires the bearer token from the spec.
  app.use('/api', (req, res, next) => {
    if (!config.apiSecretKey) return res.status(500).json({ error: 'API_SECRET_KEY is not configured' });
    if ((req.headers.authorization || '') !== `Bearer ${config.apiSecretKey}`) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    return next();
  });

  app.post('/api/join', (req, res) => {
    const body = req.body || {};
    if (!body.meeting_url || typeof body.meeting_url !== 'string') {
      return res.status(400).json({ error: 'meeting_url is required' });
    }
    const platform = body.platform || detectPlatform(body.meeting_url);
    if (!platform) return res.status(400).json({ error: 'could not detect platform from meeting_url' });
    try {
      getAdapter(platform);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const params = {
      meeting_url: body.meeting_url,
      platform,
      bot_name: body.bot_name || config.defaultBotName,
      bot_email: body.bot_email || config.defaultBotEmail,
      language: body.language || 'auto',
      max_duration_minutes: Number.isFinite(body.max_duration_minutes) ? body.max_duration_minutes : config.maxDurationMinutes,
      webhook_url: body.webhook_url || config.defaultWebhookUrl,
    };
    const job = jobManager.create(params);
    return res.status(202).json({ job_id: job.id, status: job.status, status_url: `/api/status/${job.id}` });
  });

  app.get('/api/status/:jobId', (req, res) => {
    const job = jobManager.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'job not found' });
    return res.json(jobManager.snapshot(job));
  });

  app.post('/api/stop/:jobId', async (req, res) => {
    const job = await jobManager.requestStop(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'job not found' });
    return res.json({ job_id: job.id, status: job.status, stop_requested: true });
  });

  app.get('/api/jobs', (req, res) => {
    return res.json([...jobManager.jobs.values()].map((job) => jobManager.snapshot(job)));
  });

  // Watch-links: an explicit list of links the user added themselves. The
  // watcher probes them on an interval and joins when a meeting is active.
  app.post('/api/watch', (req, res) => {
    if (!watcher) return res.status(503).json({ error: 'watch mode is not enabled' });
    const body = req.body || {};
    if (!body.meeting_url || typeof body.meeting_url !== 'string') {
      return res.status(400).json({ error: 'meeting_url is required' });
    }
    const platform = body.platform || detectPlatform(body.meeting_url);
    if (!platform) return res.status(400).json({ error: 'could not detect platform from meeting_url' });
    try {
      getAdapter(platform);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const entry = watcher.add({
      meeting_url: body.meeting_url,
      platform,
      webhook_url: body.webhook_url || '',
      bot_name: body.bot_name || '',
      bot_email: body.bot_email || '',
      language: body.language || 'auto',
    });
    return res.status(201).json({ watch_id: entry.id, state: entry.state, check_interval_minutes: config.watchIntervalMinutes });
  });

  app.get('/api/watch', (req, res) => {
    if (!watcher) return res.status(503).json({ error: 'watch mode is not enabled' });
    return res.json(watcher.list());
  });

  app.delete('/api/watch/:id', (req, res) => {
    if (!watcher) return res.status(503).json({ error: 'watch mode is not enabled' });
    if (!watcher.remove(req.params.id)) return res.status(404).json({ error: 'watch entry not found' });
    return res.status(204).end();
  });

  return app;
}

function main() {
  const config = loadConfig();
  const jobManager = new JobManager({
    maxConcurrent: config.maxConcurrentJobs,
    runJob: (job, jm) => runMeetingJob(job, jm, config),
  });
  const watcher = new WatchManager({ config, jobManager });
  const app = createApp({ config, jobManager, watcher });
  watcher.start();
  startRetentionLoop(config);
  app.listen(config.port, config.host, () => {
    console.log(`meeting-recorder API listening on ${config.host}:${config.port} (max ${config.maxConcurrentJobs} concurrent job(s))`);
  });
}

if (require.main === module) main();

module.exports = { createApp };
