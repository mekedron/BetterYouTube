import type { CardVideo } from './cardMenu';
import type { VideoFacts, Verdicts } from './feedAi';
import type { Settings } from './settings';

// The filter runs in the page's own JavaScript world, because it reads
// YouTube's data models and page config, which the isolated content-script
// world cannot see. The two worlds talk through DOM events on `document`.
// Event details cross worlds only as strings, so every payload is JSON.

/** Bridge -> page: the current config. */
export const CONFIG_EVENT = 'betteryoutube:config';
/** Page -> bridge: the page script started and needs the config. */
export const HELLO_EVENT = 'betteryoutube:hello';
/** Page -> bridge: what the filter is doing in this tab right now. */
export const STATS_EVENT = 'betteryoutube:stats';
/** Bridge -> page: a one-off command from the popup. */
export const COMMAND_EVENT = 'betteryoutube:command';
/** Bridge -> page: a question that expects an answer (see PageRequest). */
export const REQUEST_EVENT = 'betteryoutube:request';
/** Page -> bridge: the answer to a PageRequest, matched by requestId. */
export const RESPONSE_EVENT = 'betteryoutube:response';
/** Page -> bridge: videos for the feed's AI mode to judge (see JudgeRequest). */
export const JUDGE_EVENT = 'betteryoutube:judge';
/** Bridge -> page: the verdicts for a JudgeRequest, matched by batchId. */
export const VERDICTS_EVENT = 'betteryoutube:verdicts';

/** Page -> bridge: the viewer picked "Show summary" in a card's menu (see CardVideo). */
export const SUMMARY_EVENT = 'betteryoutube:summary';

/** Texts the page script shows; the bridge localizes them. */
export interface PageStrings {
  /** The item in a video card's menu. */
  showSummary: string;
}

export interface PageConfig {
  settings: Settings;
  strings: PageStrings;
}

export interface TabStats {
  /** Video cards dimmed or hidden on the page right now. */
  filteredCards: number;
  /** Why the feed's AI mode stopped judging videos in this tab, or null. */
  aiError: string | null;
}

export interface JudgeRequest {
  batchId: string;
  videos: VideoFacts[];
}

/** The verdicts, or the error that stopped the request ('no-key' when no API key is set). */
export type JudgeResult = { ok: true; verdicts: Verdicts } | { ok: false; error: string };
export type JudgeResponse = JudgeResult & { batchId: string };

/** What the popup learns about its tab: the stats, and the video on screen. */
export interface TabInfo extends TabStats {
  /** The id of the video on a watch page, else null. */
  videoId: string | null;
}

export type PageCommand = { type: 'clear-channel-cache' };

/** Without `videoId` the question is about the video open in the tab. */
export type PageRequest = { requestId: string; type: 'get-video-context'; videoId?: string };

export type PageResponse =
  | { requestId: string; ok: true; data: VideoContext }
  | { requestId: string; ok: false; error: VideoContextError };

/** What the summary is built from: the video and its transcript. */
export interface VideoContext {
  videoId: string;
  title: string;
  channel: string;
  lengthSeconds: number;
  /** The transcript as plain text, without timestamps. */
  transcript: string;
}

/**
 * Why there is no context: the tab is not on a video, the video has no
 * transcript, or YouTube refused the request.
 */
export type VideoContextError = 'not-a-video' | 'no-transcript' | 'failed';

/** Messages between the popup, the background worker and the bridge. */
export type RuntimeMessage =
  | { type: 'get-tab-stats' }
  | { type: 'tab-stats'; stats: TabStats }
  | { type: 'clear-channel-cache' }
  | { type: 'get-video-context'; videoId?: string }
  | { type: 'pause-video' }
  /** From the bridge: open the summary of a video picked in a card's menu. */
  | { type: 'show-summary'; video: CardVideo; view: Settings['view'] }
  | { type: 'video-opened'; videoId: string }
  | { type: 'summary-started'; videoId: string }
  | { type: 'judge-videos'; videos: VideoFacts[] };
