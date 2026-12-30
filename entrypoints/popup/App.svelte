<script lang="ts">
  import { onMount } from 'svelte';
  import { AUDIENCE_STEPS, t } from '../../components/format';
  import { providerLabel } from '../../components/ai/labels';
  import { COMMON_LANGUAGES, getProvider, PROVIDERS, resolveLanguage } from '../../components/ai/providers';
  import { loadApiKeys } from '../../components/ai/secrets';
  import { DEFAULT_PROMPT } from '../../components/ai/summarize';
  import type { RuntimeMessage, TabInfo } from '../../components/protocol';
  import { loadSettings, saveSettings } from '../../components/settings';
  import type { Settings } from '../../components/settings';
  import { onSummaryRequest, takeSummaryRequest } from '../../components/summaryRequest';
  import type { SummaryRequest } from '../../components/summaryRequest';
  import FeedAiSettings from './FeedAiSettings.svelte';
  import StepSlider from './StepSlider.svelte';
  import ProviderSettings from './ProviderSettings.svelte';
  import Summary from './Summary.svelte';
  import Switch from './Switch.svelte';

  // `panel`: the app runs in Chrome's side panel, which stays open while the
  // viewer changes tabs. The popup lives and closes with one tab.
  let { panel = false }: { panel?: boolean } = $props();
  const canUsePanel = 'sidePanel' in browser;

  const WEBSITE = 'https://mekedron.github.io/BetterYouTube/';
  const version = browser.runtime.getManifest().version;

  let settings = $state<Settings | null>(null);
  let keys = $state<Record<string, string>>({});
  // null: the active tab is not a YouTube page (or not loaded yet).
  let stats = $state<TabInfo | null>(null);
  let tabId = $state<number | undefined>();
  // A video picked in a card's menu; shown instead of the one open in the tab.
  let picked = $state<SummaryRequest | null>(null);
  const openVideoId = $derived(stats?.videoId ?? null);
  const videoId = $derived(picked?.videoId ?? openVideoId);
  let cacheNote = $state('');

  const SETTINGS_TABS = ['feed', 'general'] as const;
  type Tab = 'summary' | (typeof SETTINGS_TABS)[number];
  const TAB_LABELS = { summary: 'tabSummary', feed: 'tabFeed', general: 'tabGeneral' } as const;
  const TAB_KEY = 'popup-tab';
  // The summary tab exists only while the tab shows a video.
  const tabs = $derived<Tab[]>(videoId ? ['summary', ...SETTINGS_TABS] : [...SETTINGS_TABS]);

  function savedTab(): Tab {
    try {
      const value = localStorage.getItem(TAB_KEY);
      return SETTINGS_TABS.includes(value as (typeof SETTINGS_TABS)[number]) ? (value as Tab) : 'feed';
    } catch {
      return 'feed';
    }
  }

  let tab = $state<Tab>(savedTab());
  // On a video the popup opens on its summary, and moves to it again when the
  // tab goes to another video; elsewhere it shows the last settings tab.
  let shownVideo: string | null = null;
  $effect(() => {
    if (videoId && videoId !== shownVideo) {
      shownVideo = videoId;
      tab = 'summary';
    } else if (!videoId && tab === 'summary') {
      tab = savedTab();
    }
  });

  function selectTab(id: Tab) {
    tab = id;
    if (id === 'summary') return;
    try {
      localStorage.setItem(TAB_KEY, id);
    } catch {}
  }

  const aiProvider = $derived(settings ? getProvider(settings.ai.provider) : null);

  function languageLabel(code: string): string {
    try {
      const name = new Intl.DisplayNames([browser.i18n.getUILanguage()], { type: 'language' }).of(code) ?? code;
      return name.charAt(0).toUpperCase() + name.slice(1);
    } catch {
      return code;
    }
  }

  // Every edit is saved; the content scripts pick it up from storage. Saves
  // wait for a short pause, because storage.sync allows only so many writes a
  // minute and typing an instruction would exceed it.
  let lastSaved = '';
  let saveTimer = 0;
  $effect(() => {
    if (!settings) return;
    const json = JSON.stringify(settings);
    if (json === lastSaved) return;
    const snapshot = $state.snapshot(settings) as Settings;
    clearTimeout(saveTimer);
    pendingSave = () => {
      clearTimeout(saveTimer);
      pendingSave = null;
      lastSaved = json;
      void saveSettings(snapshot);
    };
    saveTimer = window.setTimeout(pendingSave, 400);
  });
  // The popup closes on any click outside it; an edit made just before is
  // written right away instead of waiting for the pause.
  let pendingSave: (() => void) | null = null;

  async function askTab(id: number): Promise<TabInfo | null> {
    try {
      const message: RuntimeMessage = { type: 'get-tab-stats' };
      return (await browser.tabs.sendMessage(id, message)) ?? null;
    } catch {
      return null;
    }
  }

  // The panel moves to the tab the viewer goes to, but only when that is a
  // YouTube page: a glance at another site must not stop a summary.
  async function followActiveTab() {
    const [active] = await browser.tabs.query({ active: true, currentWindow: true });
    if (active?.id === undefined || active.id === tabId) return;
    const info = await askTab(active.id);
    if (!info && stats) return;
    tabId = active.id;
    stats = info;
    picked = null;
  }

  async function refreshStats() {
    if (panel) await followActiveTab();
    const id = tabId;
    if (id === undefined) return;
    const info = await askTab(id);
    if (id !== tabId) return;
    // Opening another video in the tab ends the look at a picked one.
    if (stats && info?.videoId && info.videoId !== stats.videoId) picked = null;
    stats = info;
  }

  function showPicked(request: SummaryRequest) {
    if (request.tabId !== tabId) stats = null;
    tabId = request.tabId;
    picked = request;
    tab = 'summary';
    void refreshStats();
    void pauseVideo();
  }

  // Once per opening, or per video picked in a menu: a viewer who presses
  // play with the panel open keeps watching.
  async function pauseVideo() {
    const { ai } = await loadSettings();
    if (!ai.pauseVideo || ai.consent !== 'granted' || tabId === undefined) return;
    const message: RuntimeMessage = { type: 'pause-video' };
    await browser.tabs.sendMessage(tabId, message).catch(() => {});
  }

  async function clearChannelCache() {
    if (tabId === undefined || stats === null) {
      cacheNote = t('clearCacheNoTab');
      return;
    }
    const message: RuntimeMessage = { type: 'clear-channel-cache' };
    await browser.tabs.sendMessage(tabId, message).catch(() => {});
    cacheNote = t('clearCacheDone');
  }

  onMount(() => {
    loadApiKeys().then((loaded) => (keys = loaded));
    loadSettings().then((loaded) => {
      lastSaved = JSON.stringify(loaded);
      settings = loaded;
    });
    void (async () => {
      const request = await takeSummaryRequest();
      if (request) return showPicked(request);
      const [active] = await browser.tabs.query({ active: true, currentWindow: true });
      tabId ??= active?.id;
      await refreshStats();
      if (openVideoId) void pauseVideo();
    })();
    // Only the panel can be open already when a video is picked in a menu.
    const stopListening = panel
      ? onSummaryRequest(async (request) => {
          if (request.windowId !== (await browser.windows.getCurrent()).id) return;
          void takeSummaryRequest();
          showPicked(request);
        })
      : () => {};
    const poll = setInterval(refreshStats, 1000);
    const flush = () => pendingSave?.();
    window.addEventListener('pagehide', flush);
    return () => {
      clearInterval(poll);
      stopListening();
      window.removeEventListener('pagehide', flush);
    };
  });
</script>

<main class:paused={settings && !settings.enabled}>
  <header>
    <img src="/icon/48.png" alt="" width="28" height="28" />
    <h1>BetterYouTube</h1>
    {#if settings}
      <span class="master-label">{settings.enabled ? t('on') : t('off')}</span>
      <Switch bind:checked={settings.enabled} label={t('masterLabel')} />
    {/if}
  </header>

  {#if settings?.enabled && settings.feed.mode !== 'rules' && stats?.aiError}
    <div class="ai-error">
      {stats.aiError === 'no-key' ? t('statusAiNoKey') : t('statusAiError', undefined, { error: stats.aiError })}
    </div>
  {/if}

  {#if settings?.enabled && stats && stats.filteredCards > 0}
    <div class="stat">
      <b>{stats.filteredCards}</b>
      <span>{t('statFiltered')}</span>
    </div>
  {:else}
    <div class="status">
      <span class="dot" class:live={settings?.enabled && stats}></span>
      {#if settings && !settings.enabled}
        {t('statusPaused')}
      {:else if stats === null}
        {t('statusNotYouTube')}
      {:else}
        {t('statusNothing')}
      {/if}
    </div>
  {/if}

  {#if settings}
    <div class="tabs" role="tablist">
      {#each tabs as id (id)}
        <button
          type="button"
          role="tab"
          aria-selected={tab === id}
          onclick={() => selectTab(id)}
        >
          {t(TAB_LABELS[id])}
        </button>
      {/each}
    </div>

    {#if tab === 'summary'}
      <div class="summary-tab" role="tabpanel">
        {#if picked}
          <div class="picked">
            <span>{picked.title}</span>
            {#if openVideoId && openVideoId !== picked.videoId}
              <button type="button" class="link" onclick={() => (picked = null)}>{t('backToOpenVideo')}</button>
            {/if}
          </div>
        {/if}
        <!-- A fresh component per video: the previous one stops its model. -->
        {#key videoId}
          <Summary bind:settings {keys} {tabId} {videoId} onOpenSettings={() => selectTab('general')} />
        {/key}
      </div>
    {:else}
    <div class="body" class:dimmed={!settings.enabled && tab !== 'general'} inert={!settings.enabled && tab !== 'general'} role="tabpanel">
      {#if tab === 'feed'}
        <div class="card">
          <div class="row stacked">
            <div class="title">{t('feedModeTitle')}</div>
            <div class="segmented" role="radiogroup" aria-label={t('feedModeTitle')}>
              <label><input type="radio" bind:group={settings.feed.mode} value="rules" />{t('feedModeRules')}</label>
              <label><input type="radio" bind:group={settings.feed.mode} value="ai" />{t('feedModeAi')}</label>
              <label><input type="radio" bind:group={settings.feed.mode} value="both" />{t('feedModeBoth')}</label>
            </div>
            <div class="hint">
              {settings.feed.mode === 'rules'
                ? t('feedModeRulesHint')
                : settings.feed.mode === 'ai'
                  ? t('feedModeAiHint')
                  : t('feedModeBothHint')}
            </div>
          </div>
        </div>

        {#if settings.feed.mode !== 'ai'}
        <div class="card">
          <div class="row">
            <div class="text">
              <div class="title">{t('lowViewsTitle')}</div>
              <div class="hint">{t('lowViewsHint', settings.feed.lowViews.maxViews)}</div>
            </div>
            <Switch bind:checked={settings.feed.lowViews.enabled} label={t('lowViewsTitle')} />
          </div>
          {#if settings.feed.lowViews.enabled}
            <div class="extra">
              <StepSlider
                bind:value={settings.feed.lowViews.maxViews}
                steps={AUDIENCE_STEPS}
                label={t('lowViewsTitle')}
              />
            </div>
          {/if}

          <div class="row">
            <div class="text">
              <div class="title">{t('smallChannelsTitle')}</div>
              <div class="hint">{t('smallChannelsHint', settings.feed.smallChannels.minSubscribers)}</div>
            </div>
            <Switch bind:checked={settings.feed.smallChannels.enabled} label={t('smallChannelsTitle')} />
          </div>
          {#if settings.feed.smallChannels.enabled}
            <div class="extra">
              <StepSlider
                bind:value={settings.feed.smallChannels.minSubscribers}
                steps={AUDIENCE_STEPS}
                label={t('smallChannelsTitle')}
              />
            </div>
          {/if}
          {#if settings.feed.mode === 'rules' && (settings.feed.lowViews.enabled || settings.feed.smallChannels.enabled)}
            <label class="check exempt">
              <input type="checkbox" bind:checked={settings.feed.exemptSubscriptions} />
              <span>{t('exemptSubscriptions')}</span>
            </label>
          {/if}
        </div>
        {/if}

        {#if settings.feed.mode !== 'rules'}
          <div class="card">
            <FeedAiSettings bind:settings bind:keys />
            <label class="check exempt">
              <input type="checkbox" bind:checked={settings.feed.exemptSubscriptions} />
              <span>{t('exemptSubscriptions')}</span>
            </label>
          </div>
        {/if}

        <div class="card">
          <div class="row stacked">
            <div class="title">{t('areasTitle')}</div>
            <div class="chips">
              <label class="chip"><input type="checkbox" bind:checked={settings.feed.areas.home} />{t('areaHome')}</label>
              <label class="chip"><input type="checkbox" bind:checked={settings.feed.areas.watch} />{t('areaWatch')}</label>
              <label class="chip"><input type="checkbox" bind:checked={settings.feed.areas.search} />{t('areaSearch')}</label>
            </div>
          </div>
          <div class="row stacked">
            <div class="title">{t('actionTitle')}</div>
            <div class="segmented" role="radiogroup" aria-label={t('actionTitle')}>
              <label><input type="radio" bind:group={settings.feed.action} value="dim" />{t('actionDim')}</label>
              <label><input type="radio" bind:group={settings.feed.action} value="hide" />{t('actionHide')}</label>
            </div>
          </div>
        </div>
      {:else}
        <div class="card">
          <div class="row">
            <div class="text">
              <div class="title">{t('aiSettingsTitle')}</div>
              <div class="hint">{t('aiSettingsHint')}</div>
            </div>
            <Switch
              checked={settings.ai.consent === 'granted'}
              label={t('aiSettingsTitle')}
              onchange={(on: boolean) => (settings!.ai.consent = on ? 'granted' : 'declined')}
            />
          </div>
          {#if settings.ai.consent === 'granted' && aiProvider}
            <div class="extra">
              <div class="field">
                <span>{t('aiProvider')}</span>
                <select bind:value={settings.ai.provider}>
                  {#each PROVIDERS as p (p.id)}<option value={p.id}>{providerLabel(p.id)}</option>{/each}
                </select>
              </div>
              <ProviderSettings bind:settings bind:keys />
              <div class="field">
                <span>{t('aiLanguageTitle')}</span>
                <select bind:value={settings.ai.language}>
                  <option value="auto">{t('aiLanguageAuto')}</option>
                  {#each aiProvider.languages ?? COMMON_LANGUAGES as code (code)}
                    <option value={code}>{languageLabel(code)}</option>
                  {/each}
                </select>
              </div>
              {#if settings.ai.language === 'auto' && resolveLanguage(aiProvider, 'auto', browser.i18n.getUILanguage()) !== browser.i18n.getUILanguage().toLowerCase().split('-')[0]}
                <div class="hint">{t('aiLanguageNote')}</div>
              {/if}
              <label class="check">
                <input type="checkbox" bind:checked={settings.ai.autoSummarize} />
                <span>{t('aiAutoTitle')}</span>
              </label>
              <label class="check">
                <input type="checkbox" bind:checked={settings.ai.pauseVideo} />
                <span>{t('aiPauseTitle')}</span>
              </label>
              {#if aiProvider.id === 'chrome-builtin'}
                <div class="field">
                  <span>{t('aiPrepareTitle')}</span>
                  <select bind:value={settings.ai.prepare}>
                    <option value="off">{t('aiPrepareOff')}</option>
                    <option value="model">{t('aiPrepareModel')}</option>
                    <option value="summary">{t('aiPrepareSummary')}</option>
                  </select>
                </div>
                {#if settings.ai.prepare !== 'off'}
                  <div class="hint">
                    {settings.ai.prepare === 'model' ? t('aiPrepareModelHint') : t('aiPrepareSummaryHint')}
                  </div>
                {/if}
              {/if}
              <div class="prompt">
                <div class="prompt-head">
                  <span>{t('aiPromptTitle')}</span>
                  {#if settings.ai.prompt}
                    <button type="button" class="link" onclick={() => (settings!.ai.prompt = '')}>{t('aiPromptReset')}</button>
                  {:else}
                    <button type="button" class="link" onclick={() => (settings!.ai.prompt = DEFAULT_PROMPT)}>{t('aiPromptEdit')}</button>
                  {/if}
                </div>
                <textarea rows="8" bind:value={settings.ai.prompt} placeholder={DEFAULT_PROMPT}></textarea>
                <div class="hint">{t('aiPromptHint')}</div>
              </div>
            </div>
          {/if}
        </div>
        {#if canUsePanel}
          <div class="card">
            <div class="row stacked">
              <div class="title">{t('viewTitle')}</div>
              <div class="segmented" role="radiogroup" aria-label={t('viewTitle')}>
                <label><input type="radio" bind:group={settings.view} value="popup" />{t('viewPopup')}</label>
                <label><input type="radio" bind:group={settings.view} value="panel" />{t('viewPanel')}</label>
              </div>
              <div class="hint">{settings.view === 'panel' ? t('viewPanelHint') : t('viewPopupHint')}</div>
            </div>
          </div>
        {/if}
        <div class="card">
          <div class="row">
            <div class="text">
              <div class="title">{t('badgeTitle')}</div>
              <div class="hint">{t('badgeHint')}</div>
            </div>
            <Switch bind:checked={settings.badge} label={t('badgeTitle')} />
          </div>
        </div>
        <div class="card">
          <div class="row stacked">
            <div class="hint">{cacheNote || t('clearCacheHint')}</div>
            <button type="button" class="ghost" onclick={clearChannelCache}>{t('clearCache')}</button>
          </div>
        </div>
      {/if}
    </div>
    {/if}
  {/if}

  <footer>
    <span>v{version}</span>
    <span class="links">
      <a href={WEBSITE} target="_blank" rel="noreferrer">{t('website')}</a>
    </span>
  </footer>
</main>

<style>
  main {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 14px 12px;
  }

  /* In the side panel the tab's content takes the height that is left, and
     scrolls inside it. */
  :global(html.panel) main {
    height: 100vh;
  }
  :global(html.panel) .summary-tab,
  :global(html.panel) .body {
    flex: 1;
    min-height: 0;
  }
  :global(html.panel) .body {
    overflow-y: auto;
  }
  .summary-tab {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .picked {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: 0 4px;
    color: var(--fg);
    font: 600 13px/1.35 var(--font);
  }

  header {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  header img {
    border-radius: 8px;
  }
  h1 {
    flex: 1;
    margin: 0;
    font: 650 15px/1.2 var(--font);
    letter-spacing: -0.01em;
  }
  .master-label {
    color: var(--muted);
    font: 500 12px/1 var(--font);
  }

  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 58px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--panel);
    border: 1px solid var(--border);
    color: var(--muted);
    font: 500 12.5px/1.35 var(--font);
  }
  .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--track);
  }
  .dot.live {
    background: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }

  .stat {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 58px;
    padding: 9px 12px;
    border-radius: 12px;
    background: var(--panel);
    border: 1px solid var(--border);
  }
  .stat b {
    color: var(--accent-ink);
    font: 700 20px/1.1 var(--font);
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.02em;
  }
  .stat span {
    color: var(--muted);
    font: 500 12.5px/1.2 var(--font);
  }

  .tabs {
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 11px;
    background: var(--chip);
  }
  .tabs button {
    flex: 1;
    padding: 7px 6px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    font: 550 12.5px/1 var(--font);
    cursor: pointer;
  }
  .tabs button:hover {
    color: var(--fg);
  }
  .tabs button[aria-selected='true'] {
    background: var(--raised);
    color: var(--fg);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  }
  .tabs button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 330px;
    transition: opacity 0.18s ease;
  }
  .body.dimmed {
    opacity: 0.45;
  }

  .ai-error {
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent-ink);
    font: 400 12.5px/1.4 var(--font);
  }
  .card {
    border-radius: 14px;
    background: var(--panel);
    border: 1px solid var(--border);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 44px;
    padding: 10px 12px;
  }
  .row + .row,
  .extra + .row {
    border-top: 1px solid var(--border);
  }
  .row.stacked {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .row.stacked .ghost {
    align-self: flex-start;
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  .title {
    flex: 1;
    color: var(--fg);
    font: 550 13.5px/1.3 var(--font);
  }
  .hint {
    margin-top: 2px;
    color: var(--muted);
    font: 400 12px/1.35 var(--font);
  }
  .extra {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 0 12px 12px;
  }

  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--body);
    font: 400 12.5px/1.3 var(--font);
    cursor: pointer;
  }
  .exempt {
    padding: 12px;
    border-top: 1px solid var(--border);
  }
  .check input {
    width: 15px;
    height: 15px;
    margin: 0;
    accent-color: var(--accent);
  }

  .field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    color: var(--body);
    font: 400 12.5px/1.3 var(--font);
  }
  select {
    max-width: 60%;
    padding: 5px 8px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--panel);
    color: var(--fg);
    font: 500 12.5px/1.2 var(--font);
  }
  .prompt {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .prompt-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: var(--body);
    font: 400 12.5px/1.3 var(--font);
  }
  textarea {
    width: 100%;
    resize: vertical;
    padding: 8px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 9px;
    background: var(--panel);
    color: var(--fg);
    font: 400 12.5px/1.4 var(--font);
  }
  textarea:focus,
  select:focus {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--muted);
    font: 500 12px/1 var(--font);
    cursor: pointer;
  }
  .link:hover {
    color: var(--fg);
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    padding: 6px 11px;
    border-radius: 999px;
    border: 1px solid var(--border-strong);
    color: var(--body);
    font: 500 12.5px/1 var(--font);
    cursor: pointer;
    user-select: none;
    transition:
      background 0.15s ease,
      border-color 0.15s ease,
      color 0.15s ease;
  }
  .chip input,
  .segmented input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .chip:has(input:checked) {
    border-color: transparent;
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .chip:has(input:focus-visible),
  .segmented label:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .segmented {
    display: inline-flex;
    align-self: flex-start;
    padding: 2px;
    border-radius: 9px;
    background: var(--chip);
  }
  .segmented label {
    padding: 5px 11px;
    border-radius: 7px;
    color: var(--muted);
    font: 500 12.5px/1 var(--font);
    cursor: pointer;
    user-select: none;
  }
  .segmented label:has(input:checked) {
    background: var(--raised);
    color: var(--fg);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  }

  .ghost {
    flex: none;
    padding: 7px 11px;
    border: 1px solid var(--border-strong);
    border-radius: 9px;
    background: transparent;
    color: var(--fg);
    font: 500 12.5px/1 var(--font);
    cursor: pointer;
  }
  .ghost:hover {
    background: var(--chip);
  }

  footer {
    display: flex;
    justify-content: space-between;
    padding: 0 4px;
    color: var(--muted);
    font: 400 11.5px/1 var(--font);
  }
  .links {
    display: flex;
    gap: 12px;
  }
  footer a {
    color: var(--muted);
    text-decoration: none;
  }
  footer a:hover {
    color: var(--fg);
  }
</style>
