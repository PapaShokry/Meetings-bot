'use strict';

const { makeJobId } = require('./utils');

const STATUS = ['queued', 'joining', 'in_lobby', 'recording', 'stopping', 'transcribing', 'completed', 'failed', 'stopped'];

/** In-memory job queue with a concurrency cap. The worker function is
 * injected, which keeps the API layer unit-testable without a browser. */
class JobManager {
  constructor({ maxConcurrent = 1, runJob }) {
    this.maxConcurrent = maxConcurrent;
    this.runJob = runJob;
    this.jobs = new Map();
    this.queue = [];
    this.active = 0;
  }

  create(params) {
    const job = {
      id: makeJobId(),
      params,
      status: 'queued',
      error: null,
      stopReason: null,
      stopRequested: false,
      startedAt: null,
      endedAt: null,
      durationSeconds: null,
      transcriptText: null,
      artifacts: null,
      _stopHandle: null,
      createdAt: new Date().toISOString(),
    };
    this.jobs.set(job.id, job);
    this.queue.push(job.id);
    this._pump();
    return job;
  }

  get(id) {
    return this.jobs.get(id) || null;
  }

  snapshot(job) {
    const { _stopHandle, ...pub } = job;
    return { ...pub, position: job.status === 'queued' ? this.queue.indexOf(job.id) + 1 : 0 };
  }

  /** Ask a running job to stop recording and go straight to post-processing. */
  async requestStop(id, reason = 'manual_stop') {
    const job = this.jobs.get(id);
    if (!job) return null;
    job.stopRequested = true;
    if (job._stopHandle) await job._stopHandle.stop(reason);
    return job;
  }

  setStatus(job, status, extra = {}) {
    if (!STATUS.includes(status)) throw new Error(`Unknown status: ${status}`);
    job.status = status;
    Object.assign(job, extra);
  }

  _pump() {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const id = this.queue.shift();
      const job = this.jobs.get(id);
      if (job) this._run(job);
    }
  }

  async _run(job) {
    this.active += 1;
    try {
      await this.runJob(job, this);
      if (job.status !== 'failed') {
        this.setStatus(job, job.stopRequested || job.status === 'stopped' ? 'stopped' : 'completed');
      }
    } catch (err) {
      this.setStatus(job, 'failed', { error: err.message });
    } finally {
      job.endedAt = job.endedAt || new Date().toISOString();
      if (job.startedAt) {
        job.durationSeconds = Math.round((new Date(job.endedAt) - new Date(job.startedAt)) / 1000);
      }
      this.active -= 1;
      this._pump();
    }
  }
}

module.exports = { JobManager, STATUS };
