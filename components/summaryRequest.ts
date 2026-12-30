import type { CardVideo } from './cardMenu';

// A video picked through "Show summary" in a card's menu, on its way to the
// popup or the side panel. The background script opens one of them and leaves
// the request in session storage. A page that is just opening takes it on
// start; a side panel that is already open sees the change.

export interface SummaryRequest extends CardVideo {
  /** The YouTube tab it was picked in, which reads the transcript. */
  tabId: number;
  windowId: number;
  /** When it was picked, in ms. */
  at: number;
}

const KEY = 'summary-request';
/** A request nobody took, because nothing opened, must not surface later. */
const MAX_AGE_MS = 15_000;

export function saveSummaryRequest(request: SummaryRequest): Promise<void> {
  return browser.storage.session.set({ [KEY]: request });
}

/** The waiting request, removed so that it is shown once. */
export async function takeSummaryRequest(): Promise<SummaryRequest | null> {
  try {
    const request = (await browser.storage.session.get(KEY))[KEY] as SummaryRequest | undefined;
    if (!request) return null;
    await browser.storage.session.remove(KEY);
    return Date.now() - request.at < MAX_AGE_MS ? request : null;
  } catch {
    return null;
  }
}

/** Calls `listener` for requests made while this page is open; returns the way to stop. */
export function onSummaryRequest(listener: (request: SummaryRequest) => void): () => void {
  const handler = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    const request = area === 'session' ? (changes[KEY]?.newValue as SummaryRequest | undefined) : undefined;
    if (request) listener(request);
  };
  browser.storage.onChanged.addListener(handler);
  return () => browser.storage.onChanged.removeListener(handler);
}
