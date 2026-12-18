import type { GhosttyHost } from "@t3tools/terminal-ghostty/host";
import { getLocale, getMessages, type M, mSource, msg, onLocaleChange } from "gt-react";

import { isMonospaceFamily } from "../../appearanceFonts";
import {
  namedClipboardTarget,
  readTextFromClipboard,
  writeTextToClipboard,
} from "../../hooks/useCopyToClipboard";
import { SELECTION_MULTI_CLICK_INTERVAL_MS } from "../../lib/selectionActions";
import { observeResize } from "../../lib/observeResize";

const terminalLabels = (resolve: M) => ({
  input: resolve(msg("Terminal input")),
  scrollback: resolve(msg("Terminal scrollback")),
  clipboardInput: resolve(msg("terminal input")),
  clipboardSelection: resolve(msg("terminal selection")),
});

// Labels are read synchronously, so the active locale's labels are kept here once loaded.
let loadedLabels: {
  readonly locale: string;
  readonly labels: ReturnType<typeof terminalLabels>;
} | null = null;

const labels = () =>
  loadedLabels?.locale === getLocale() ? loadedLabels.labels : terminalLabels(mSource);

function subscribeLabels(listener: () => void): () => void {
  const refresh = async () => {
    const locale = getLocale();
    const next = await getMessages();
    if (locale !== getLocale()) return;
    loadedLabels = { locale, labels: terminalLabels(next) };
    listener();
  };
  void refresh();
  return onLocaleChange(() => void refresh());
}

/** The web app's translations, resize batching and font probe, for every surface it creates. */
export const webGhosttyHost: GhosttyHost = {
  observeResize: (element, callback) => observeResize(element, () => callback()),
  isMonospaceFamily,
  labels,
  readClipboardText: () => readTextFromClipboard(namedClipboardTarget(labels().clipboardInput)),
  writeClipboardText: async (text) => {
    await writeTextToClipboard(text, namedClipboardTarget(labels().clipboardSelection));
  },
  subscribeLabels,
  selectionMultiClickIntervalMs: SELECTION_MULTI_CLICK_INTERVAL_MS,
  primaryPasteEnabled: () => window.desktopBridge?.getPrimaryPasteEnabled?.() !== false,
};
