import { beforeEach, describe, expect, it } from "vite-plus/test";

import { acquireBrowserSurface, useBrowserSurfaceStore } from "./browserSurfaceStore";

describe("browserSurfaceStore", () => {
  beforeEach(() => {
    useBrowserSurfaceStore.setState({ activityByTabId: {}, byTabId: {} });
  });

  it("ignores updates and releases from a stale surface lease", () => {
    const tabId = "leased-browser-surface";
    const staleRect = { x: 0, y: 0, width: 500, height: 700 };
    const liveRect = { x: 10, y: 20, width: 900, height: 640 };
    const staleLease = acquireBrowserSurface(tabId);
    staleLease.present(staleRect, true);

    const liveLease = acquireBrowserSurface(tabId);
    liveLease.present(liveRect, true);
    expect(staleLease.present(staleRect, true)).toBe(false);
    staleLease.release();

    expect(useBrowserSurfaceStore.getState().byTabId[tabId]).toMatchObject({
      rect: liveRect,
      visible: true,
    });
  });

  it("restores input when a view-only floating surface returns to the panel", () => {
    const tabId = "view-only-browser";
    const rect = { x: 0, y: 0, width: 320, height: 240 };
    const floating = acquireBrowserSurface(tabId, true);
    floating.present(rect, true, 12, 48, false);
    expect(useBrowserSurfaceStore.getState().byTabId[tabId]?.interactive).toBe(false);

    const panel = acquireBrowserSurface(tabId);
    panel.present(rect, true);
    floating.present(rect, true, 12, 48, false);
    floating.release();
    expect(useBrowserSurfaceStore.getState().byTabId[tabId]?.interactive).toBe(true);
    panel.release();
  });
});
