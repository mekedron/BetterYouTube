// Adds "Show summary" to the "⋮" menu of every video card, next to YouTube's
// own "Add to queue" and "Save to Watch later". Runs in YouTube's page world:
// the card's video id is in its data model, and the menu is closed through
// its own element's method.

type YtElement = Element & {
  data?: any;
  componentProps?: { data?: () => any };
};
type Dropdown = Element & { close?: () => void; refit?: () => void };

/** The video a card shows. */
export interface CardVideo {
  videoId: string;
  title: string;
}

const ITEM_CLASS = 'byt-menu-item';

const CARDS = [
  'yt-lockup-view-model',
  'ytd-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-grid-video-renderer',
  'ytd-playlist-video-renderer',
  'ytd-playlist-panel-video-renderer',
  'ytd-rich-item-renderer',
].join(',');

// The "⋮" button, in the current lockup layout and the older renderers.
const MENU_BUTTONS = '.ytLockupMetadataViewModelMenuButton button, ytd-menu-renderer yt-icon-button button';

// The part of an open menu that holds YouTube's items, in both layouts. The
// item goes in front of the list, not into it, because YouTube redraws the
// list's children for every card.
const MENU_LISTS = [
  'ytd-popup-container tp-yt-iron-dropdown yt-sheet-view-model yt-list-view-model',
  'ytd-popup-container tp-yt-iron-dropdown ytd-menu-popup-renderer > #items',
].join(',');

/** How long after the click the menu may still be opening or redrawing. */
const OPENING_MS = 2000;

export const CARD_MENU_CSS = `
  .${ITEM_CLASS} {
    display: flex;
    align-items: center;
    flex: none;
    box-sizing: border-box;
    width: 100%;
    height: 40px;
    margin: 0;
    padding: 0 16px;
    border: 0;
    background: transparent;
    font: 400 14px/20px Roboto, Arial, sans-serif;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }
  .${ITEM_CLASS}:hover, .${ITEM_CLASS}:focus-visible {
    background: rgba(128, 128, 128, 0.2);
    outline: none;
  }
  .${ITEM_CLASS} svg { flex: none; width: 24px; height: 24px; margin-right: 12px; }
  /* The older menu scrolls its list, whose height YouTube computes without
     this item; as a column, the list gives up the item's height itself. */
  ytd-menu-popup-renderer:has(> .${ITEM_CLASS}) { display: flex !important; flex-direction: column; }
  ytd-menu-popup-renderer:has(> .${ITEM_CLASS}) > #items { min-height: 0; }
  ytd-menu-popup-renderer > .${ITEM_CLASS} { height: 44px; padding-top: 8px; }
`;

/** The video of a card, or null for playlists, mixes, Shorts and ads. */
function videoOf(card: YtElement): CardVideo | null {
  const lockup = (card.matches('yt-lockup-view-model') ? card : card.querySelector('yt-lockup-view-model')) as
    | YtElement
    | null;
  let videoId: string | undefined;
  if (lockup) {
    let model: any = null;
    try {
      model = lockup.componentProps?.data?.() ?? null;
    } catch {}
    // On Home the model sits on the grid cell around the lockup.
    model ??= (lockup.closest('ytd-rich-item-renderer') as YtElement | null)?.data?.content?.lockupViewModel;
    if (model?.contentType && model.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
    videoId = model?.contentId;
  } else {
    videoId = card.data?.videoId;
  }
  // A link into a list belongs to a playlist or a mix as often as to a video.
  if (!videoId) {
    const link = card.querySelector<HTMLAnchorElement>('a[href*="/watch?"]');
    const params = link ? new URL(link.href).searchParams : null;
    if (params && !params.has('list')) videoId = params.get('v') ?? undefined;
  }
  if (!videoId || !/^[\w-]{11}$/.test(videoId)) return null;
  return { videoId, title: card.querySelector('#video-title, h3')?.textContent?.trim() ?? '' };
}

function buildIcon(): SVGElement {
  // Built node by node: YouTube's Trusted Types policy refuses innerHTML.
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M4 6h16M4 12h10M4 18h7M18.5 13l1.2 2.8 2.8 1.2-2.8 1.2-1.2 2.8-1.2-2.8-2.8-1.2 2.8-1.2z');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

interface Options {
  /** The item's text, or null when summaries are switched off. */
  label: () => string | null;
  onPick: (video: CardVideo) => void;
}

export function watchCardMenus({ label, onPick }: Options) {
  let item: HTMLButtonElement | null = null;
  let frame = 0;

  function remove() {
    cancelAnimationFrame(frame);
    item?.remove();
    item = null;
  }

  function build(video: CardVideo, text: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = ITEM_CLASS;
    button.setAttribute('role', 'menuitem');
    button.append(buildIcon(), text);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const dropdown = button.closest('tp-yt-iron-dropdown') as Dropdown | null;
      // First, while the click still counts as the viewer's: Chrome opens
      // the side panel only in answer to one.
      onPick(video);
      dropdown?.close?.();
      remove();
    });
    return button;
  }

  // Runs before each paint while the menu opens, so the item appears with
  // YouTube's own ones, and again if YouTube redraws the menu around it.
  function place(until: number) {
    const list = [...document.querySelectorAll<HTMLElement>(MENU_LISTS)].find((el) => el.offsetParent && el.offsetHeight);
    if (list && item && list.previousElementSibling !== item) {
      // YouTube's own text color: it follows the theme, whatever the theme's
      // variables are called.
      item.style.color = getComputedStyle(list.firstElementChild ?? list).color;
      list.before(item);
      (list.closest('tp-yt-iron-dropdown') as Dropdown | null)?.refit?.();
    }
    if (performance.now() < until) frame = requestAnimationFrame(() => place(until));
  }

  // Capture, because YouTube stops the event on its way up.
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target as Element | null;
      if (!target?.closest || (item && item.contains(target))) return;
      // YouTube reuses one menu element for all its menus, so any other click
      // takes the item out before another menu can show it.
      remove();
      const card = target.closest(MENU_BUTTONS)?.closest(CARDS);
      const text = label();
      const video = card && text ? videoOf(card) : null;
      if (!video || !text) return;
      item = build(video, text);
      place(performance.now() + OPENING_MS);
    },
    true,
  );
}
