import { chromeBuiltin } from '../../components/ai/chromeBuiltin';
import { JobRunner, WARM_KEEP_MS } from '../../components/ai/jobs';
import type { JobMessage } from '../../components/ai/jobs';
import { systemPrompt } from '../../components/ai/summarize';
import type { AiSession, ProviderConfig } from '../../components/ai/types';

// Writes summaries and answers while the popup is closed (see
// components/ai/jobs.ts), and keeps the built-in model loaded when the viewer
// asked for that. Of the extension APIs only messaging works here, so finished
// conversations go to the background script to be saved.

const CONFIG: ProviderConfig = { model: '', effort: 'default', baseUrl: '', agent: 'claude', apiKey: '' };

const runner = new JobRunner((ref, history) => {
  browser.runtime.sendMessage({ type: 'offscreen-done', ref, history } satisfies JobMessage).catch(() => {});
});

let warm: { session: AiSession; timer: number } | null = null;

function release() {
  if (!warm) return;
  clearTimeout(warm.timer);
  warm.session.destroy();
  warm = null;
}

async function warmUp(language: string) {
  if (warm) {
    clearTimeout(warm.timer);
    warm.timer = window.setTimeout(release, WARM_KEEP_MS);
    return;
  }
  // Chrome downloads the model only after a click, never from here.
  if ((await chromeBuiltin.status(language, CONFIG)) !== 'ready') return;
  const session = await chromeBuiltin.createSession({
    system: systemPrompt(language),
    history: [],
    language,
    config: CONFIG,
    signal: new AbortController().signal,
  });
  release();
  warm = { session, timer: window.setTimeout(release, WARM_KEEP_MS) };
}

browser.runtime.onMessage.addListener((message: JobMessage, _sender, sendResponse) => {
  if (message?.type === 'offscreen-warm') {
    void warmUp(message.language).catch(() => {});
  } else if (message?.type === 'offscreen-summarize') {
    release();
    runner.summarize(message.job, message.video);
    sendResponse(true);
  } else if (message?.type === 'offscreen-ask') {
    runner.ask(message.job);
    sendResponse(true);
  } else if (message?.type === 'offscreen-status') {
    sendResponse(runner.status(message.ref));
  }
  return undefined;
});
