type MessageKey = Parameters<typeof browser.i18n.getMessage>[0];

/** A translated message; `{n}` becomes `n` as a compact number, `{name}` the matching `vars` entry. */
export function t(key: MessageKey, n?: number, vars: Record<string, string | number> = {}): string {
  let message = browser.i18n.getMessage(key) || key;
  if (n !== undefined) message = message.replace('{n}', formatCount(n));
  for (const [name, value] of Object.entries(vars)) message = message.replace(`{${name}}`, String(value));
  return message;
}

// Created on first use, not on import: WXT's auto-import adds this module to
// any file with a variable named `t`, and the offscreen document has no
// `browser.i18n`, so an import that calls it would stop that page from loading.
let compact: Intl.NumberFormat | undefined;

export function formatCount(n: number): string {
  compact ??= new Intl.NumberFormat(browser.i18n.getUILanguage(), { notation: 'compact', maximumFractionDigits: 1 });
  return compact.format(n);
}

/** Slider stops for view and subscriber thresholds. */
export const AUDIENCE_STEPS = [
  1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000,
];
