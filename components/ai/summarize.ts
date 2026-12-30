import type { VideoContext } from '../protocol';
import type { AiProvider, AiSession, ChatTurn, ProviderConfig } from './types';

// Builds the prompts and runs a summary or a follow-up question through any
// provider. A summary prompt is the viewer's prompt, or the built-in one when
// theirs is empty, followed by the video's title, channel, length and
// transcript. The viewer's prompt replaces the built-in one whole, layout
// included; only the answer language comes from its own setting.

// The layout keeps small on-device models from drifting into long prose.
// Time ranges are left out: Chrome's model gets them wrong.
export const DEFAULT_PROMPT = `I don't have time to watch this video. What is it about?

Be concrete and very brief. Start with the answer itself, with no introduction or closing remarks. Use only what the transcript says.

Use exactly this layout, and keep every line under 20 words.

**In short:** what the video really is, and whether it has substance or is mostly filler.

**What's in it**
- One main point or part per line, with concrete details. 3 to 5 lines.

**Worth watching?** Who it is for, and which part to watch, if any.`;

// Follow-up answers are plain text. Without this note, small models repeat
// the summary layout for every question.
const FOLLOW_UP_NOTE = '(Answer this question directly in a few sentences, without the summary layout.)';

/** Input tokens kept free for the reply and the provider's own overhead. */
const REPLY_RESERVE = 700;

export type Stage =
  | { kind: 'downloading'; progress: number }
  | { kind: 'reading' }
  | { kind: 'part'; index: number; count: number }
  | { kind: 'writing' };

export interface RunOptions {
  provider: AiProvider;
  config: ProviderConfig;
  language: string;
  signal: AbortSignal;
  onStage: (stage: Stage) => void;
}

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

// The last line of a summary prompt. It names the language: told only to match
// "the language of the answer", Chrome's model can write an English summary
// under Japanese headings. After a long transcript, the end is also what a
// small model follows best.
function languageNote(language: string): string {
  return `Write the whole answer, headings included, in ${languageName(language)}.`;
}

export function systemPrompt(language: string): string {
  return `You answer questions about a YouTube video from its transcript. Always answer in ${languageName(language)}.`;
}

function duration(seconds: number): string {
  if (!seconds) return 'unknown';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function videoBlock(video: VideoContext, label: string, body: string): string {
  return `Title: ${video.title}\nChannel: ${video.channel || 'unknown'}\nLength: ${duration(video.lengthSeconds)}\n\n${label}:\n${body}`;
}

// Splits text into pieces of at most `size` characters, at a sentence or word
// boundary when one is close.
function split(text: string, size: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('. ', size);
    if (cut < size * 0.6) cut = rest.lastIndexOf(' ', size);
    if (cut < size * 0.6) cut = size;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1);
  }
  if (rest.trim()) parts.push(rest.trim());
  return parts;
}

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text.trim();
}

async function openSession(options: RunOptions, history: ChatTurn[]): Promise<AiSession> {
  return options.provider.createSession({
    system: systemPrompt(options.language),
    history,
    language: options.language,
    config: options.config,
    signal: options.signal,
    onDownloadProgress: (progress) => options.onStage({ kind: 'downloading', progress }),
  });
}

/**
 * A summary run: yields the summary as it is written. When it finishes,
 * `conversation` holds the turns to continue from with ask().
 */
export class Conversation {
  history: ChatTurn[] = [];
  private session: AiSession | null = null;

  constructor(private options: RunOptions) {}

  /** Restores a finished conversation, for follow-up questions after the popup reopens. */
  static restore(options: RunOptions, history: ChatTurn[]): Conversation {
    const c = new Conversation(options);
    c.history = history;
    return c;
  }

  async *summarize(video: VideoContext, instruction: string): AsyncIterable<string> {
    const { onStage } = this.options;
    onStage({ kind: 'reading' });
    const session = await openSession(this.options, []);
    this.session = session;

    const note = languageNote(this.options.language);
    let prompt = `${instruction}\n\n${videoBlock(video, 'Transcript', video.transcript)}\n\n${note}`;
    const whole = await session.measure(prompt);
    if (whole.tokens > whole.room - REPLY_RESERVE) {
      prompt = `${instruction}\n\n${videoBlock(video, 'Notes on the transcript, part by part', await this.notes(video, session, whole))}\n\n${note}`;
    }

    onStage({ kind: 'writing' });
    let summary = '';
    for await (const chunk of session.ask(prompt, this.options.signal)) {
      summary += chunk;
      yield chunk;
    }
    this.history = [
      { role: 'user', content: prompt },
      { role: 'assistant', content: summary.trim() },
    ];
  }

  // A transcript longer than the model's window is read in parts, each in a
  // fresh session; the summary is then written from the parts' notes.
  private async notes(video: VideoContext, session: AiSession, whole: { tokens: number; room: number }) {
    const charsPerToken = video.transcript.length / Math.max(1, whole.tokens);
    const partTokens = Math.max(500, Math.floor((whole.room - REPLY_RESERVE - 200) * 0.85));
    const parts = split(video.transcript, Math.floor(partTokens * charsPerToken));
    const notes: string[] = [];
    for (const [i, part] of parts.entries()) {
      this.options.onStage({ kind: 'part', index: i + 1, count: parts.length });
      const partSession = await openSession(this.options, []);
      try {
        const ask =
          `This is part ${i + 1} of ${parts.length} of the transcript of a video titled "${video.title}". ` +
          `List its key points in at most 4 short bullet points.\n\nTranscript part:\n${part}`;
        notes.push(`Part ${i + 1}:\n${await collect(partSession.ask(ask, this.options.signal))}`);
      } finally {
        partSession.destroy();
      }
    }
    let joined = notes.join('\n\n');
    // Notes that still overflow lose their tail rather than failing the summary.
    const fit = await session.measure(joined);
    if (fit.tokens > fit.room - REPLY_RESERVE - 300) {
      joined = joined.slice(0, Math.floor((fit.room - REPLY_RESERVE - 300) * (joined.length / fit.tokens)));
    }
    return joined;
  }

  /** A follow-up question about the same video; yields the answer as it is written. */
  async *ask(question: string): AsyncIterable<string> {
    if (!this.session) {
      this.options.onStage({ kind: 'reading' });
      this.session = await openSession(this.options, this.history);
    }
    this.options.onStage({ kind: 'writing' });
    let answer = '';
    for await (const chunk of this.session.ask(`${question}\n\n${FOLLOW_UP_NOTE}`, this.options.signal)) {
      answer += chunk;
      yield chunk;
    }
    this.history = [...this.history, { role: 'user', content: question }, { role: 'assistant', content: answer.trim() }];
  }

  destroy() {
    this.session?.destroy();
    this.session = null;
  }
}
