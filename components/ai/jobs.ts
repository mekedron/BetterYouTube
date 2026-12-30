import { chromeBuiltin } from './chromeBuiltin';
import { getProvider } from './providers';
import { Conversation } from './summarize';
import type { Stage } from './summarize';
import { ProviderError } from './types';
import type { ChatTurn, ProviderConfig } from './types';
import type { VideoContext } from '../protocol';

// Summaries and follow-up answers are written outside the popup, so closing it
// by accident loses nothing: opened again, it shows the text written so far.
//
// The popup and the side panel only start a job and follow it, and talk only
// to the background script. That reads the transcript from the YouTube tab and
// hands the job to a JobRunner:
// - in the offscreen document (Chrome), for the built-in model, which runs
//   only in a page, and for the cloud APIs, whose requests outlive an idle
//   background script there;
// - in the background script itself, for the coding agents, because native
//   messaging does not reach the offscreen document, and in Firefox, which has
//   no offscreen documents.

/** One video's summary with one set of choices (see fingerprint() in cache.ts). */
export interface JobRef {
  videoId: string;
  print: string;
}

export interface JobSetup extends JobRef {
  provider: string;
  config: ProviderConfig;
  language: string;
}

export type SummaryJob = JobSetup & {
  instruction: string;
  /** Started before the viewer asked (see prepare.ts); a newer video replaces it. */
  prepared?: boolean;
};
export type QuestionJob = JobSetup & { question: string; history: ChatTurn[] };

export type JobError =
  | { kind: 'no-transcript' }
  | { kind: 'no-video-data' }
  /** `message` holds the provider's own words, when it gave any. */
  | { kind: 'model'; message: string };

export type JobStatus =
  /** `question` is set while a follow-up is being answered. */
  | { state: 'running'; text: string; stage: Stage; question: string }
  | { state: 'done'; history: ChatTurn[] }
  | { state: 'failed'; error: JobError };

export type JobMessage =
  /** From the popup to the background script. `tabId` is the YouTube tab that reads the transcript. */
  | { type: 'job-summarize'; job: SummaryJob; tabId: number }
  | { type: 'job-ask'; job: QuestionJob }
  | { type: 'job-status'; ref: JobRef }
  /** Between the background script and the offscreen document. */
  | { type: 'offscreen-warm'; language: string }
  | { type: 'offscreen-summarize'; job: SummaryJob; video: VideoContext }
  | { type: 'offscreen-ask'; job: QuestionJob }
  | { type: 'offscreen-status'; ref: JobRef }
  | { type: 'offscreen-done'; ref: JobRef; history: ChatTurn[] };

export const jobKey = (ref: JobRef) => `${ref.videoId}|${ref.print}`;

/** How long a loaded model is kept in memory with nothing to do. */
export const WARM_KEEP_MS = 10 * 60_000;

/** A viewer skipping through videos with the side panel open must not pile up summaries. */
const MAX_RUNNING = 2;
const MAX_KEPT = 20;

interface Job {
  status: JobStatus;
  conversation: Conversation;
  abort: AbortController;
  prepared: boolean;
}

export class JobRunner {
  /** Oldest first. */
  private jobs = new Map<string, Job>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  /** `onDone` saves a finished conversation. */
  constructor(private onDone: (ref: JobRef, history: ChatTurn[]) => void) {}

  status(ref: JobRef): JobStatus | null {
    const job = this.jobs.get(jobKey(ref));
    if (!job) return null;
    // Someone is looking at it, so it is no longer a guess to throw away.
    job.prepared = false;
    return job.status;
  }

  summarize(setup: SummaryJob, video: VideoContext) {
    if (this.isRunning(setup)) return;
    const job = this.open(setup, '', []);
    job.prepared = setup.prepared ?? false;
    void this.run(setup, job, async function* () {
      // Chrome downloads its model only after a click in the popup.
      if (setup.prepared && (await chromeBuiltin.status(setup.language, setup.config)) !== 'ready') {
        throw new Error('not ready');
      }
      yield* job.conversation.summarize(video, setup.instruction);
    });
  }

  ask(setup: QuestionJob) {
    if (this.isRunning(setup)) return;
    const job = this.open(setup, setup.question, setup.history);
    void this.run(setup, job, () => job.conversation.ask(setup.question));
  }

  private isRunning(ref: JobRef): boolean {
    return this.jobs.get(jobKey(ref))?.status.state === 'running';
  }

  private open(setup: JobSetup, question: string, history: ChatTurn[]): Job {
    clearTimeout(this.idleTimer);
    const key = jobKey(setup);
    const previous = this.jobs.get(key);
    this.jobs.delete(key);
    this.makeRoom();

    const status: JobStatus = { state: 'running', text: '', stage: { kind: 'reading' }, question };
    // A question goes to the session that wrote the summary while it is still
    // loaded; a new one would read the whole transcript again.
    if (question && previous?.status.state === 'done') {
      const job: Job = { ...previous, status };
      this.jobs.set(key, job);
      return job;
    }
    previous?.conversation.destroy();

    const abort = new AbortController();
    const options = {
      provider: getProvider(setup.provider),
      config: setup.config,
      language: setup.language,
      signal: abort.signal,
      // Chrome reports download progress on every new session, even with the
      // model already on disk.
      onStage: (stage: Stage) => {
        const now = this.jobs.get(key)?.status;
        if (stage.kind !== 'downloading' && now?.state === 'running') now.stage = stage;
      },
    };
    const conversation = question ? Conversation.restore(options, history) : new Conversation(options);
    const job: Job = { status, conversation, abort, prepared: false };
    this.jobs.set(key, job);
    return job;
  }

  private makeRoom() {
    const running = [...this.jobs].filter(([, job]) => job.status.state === 'running');
    const kept = running.filter(([, job]) => !job.prepared);
    const stop = [...running.filter(([, job]) => job.prepared), ...kept.slice(0, Math.max(0, kept.length - MAX_RUNNING + 1))];
    for (const [key, job] of stop) {
      this.jobs.delete(key);
      job.abort.abort();
    }
    for (const [key, job] of this.jobs) {
      if (job.status.state === 'running') continue;
      // Only the latest conversation stays loaded; the others keep their text.
      job.conversation.destroy();
      if (this.jobs.size >= MAX_KEPT) this.jobs.delete(key);
    }
  }

  private async run(ref: JobRef, job: Job, write: () => AsyncIterable<string>) {
    try {
      for await (const chunk of write()) if (job.status.state === 'running') job.status.text += chunk;
      job.status = { state: 'done', history: job.conversation.history };
      this.onDone({ videoId: ref.videoId, print: ref.print }, job.conversation.history);
      this.idleTimer = setTimeout(() => job.conversation.destroy(), WARM_KEEP_MS);
    } catch (e) {
      job.status = { state: 'failed', error: { kind: 'model', message: e instanceof ProviderError ? e.message : '' } };
      job.conversation.destroy();
    }
  }
}

function send(message: JobMessage): Promise<unknown> {
  return browser.runtime.sendMessage(message);
}

export function startSummary(job: SummaryJob, tabId: number): Promise<unknown> {
  return send({ type: 'job-summarize', job, tabId });
}

export function startQuestion(job: QuestionJob): Promise<unknown> {
  return send({ type: 'job-ask', job });
}

/** What is known about this video's summary, or null when nothing was started. */
export async function jobStatus(ref: JobRef): Promise<JobStatus | null> {
  try {
    return ((await send({ type: 'job-status', ref })) as JobStatus | undefined) ?? null;
  } catch {
    return null;
  }
}
