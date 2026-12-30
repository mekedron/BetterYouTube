// Getting Chrome's built-in model ready before the popup opens. When the
// viewer turns it on, the background script waits until a video has stayed
// open for PREPARE_DELAY_MS, then has the offscreen document either load the
// model or start the summary as an ordinary job (see jobs.ts), which the popup
// follows like any other.

export const PREPARE_DELAY_MS = 3000;
