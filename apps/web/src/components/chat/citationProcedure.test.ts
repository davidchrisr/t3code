import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../../session-logic";
import {
  type CitedThreadSnapshot,
  citedThreadSnapshot,
  loadCitedHistory,
  resolveCitationPhase,
} from "./citationProcedure";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

function scriptedHistory(snapshots: ReadonlyArray<CitedThreadSnapshot | null>) {
  const controller = new AbortController();
  let reads = 0;
  let loads = 0;
  return {
    controller,
    get loads() {
      return loads;
    },
    run: (results: ReadonlyArray<"loaded" | "noop" | "error"> = []) =>
      loadCitedHistory({
        signal: controller.signal,
        readThread: async () => snapshots[Math.min(reads++, snapshots.length - 1)] ?? null,
        loadThrough: async () => {
          const result = results[loads++] ?? "loaded";
          return result === "error" ? { _tag: "error", message: "offline" } : { _tag: result };
        },
      }),
  };
}

const notLoaded = {
  message: null,
  hasMoreHistory: true,
  deferredTurnFolds: 0,
} satisfies CitedThreadSnapshot;

describe("loadCitedHistory", () => {
  it("reports a missing visualization by its source type", async () => {
    await expect(
      loadCitedHistory({
        sourceName: "visualization",
        signal: new AbortController().signal,
        readThread: async () => ({ message: null, hasMoreHistory: false, deferredTurnFolds: 0 }),
        loadThrough: async () => ({ _tag: "noop" }),
      }),
    ).resolves.toMatchObject({ _tag: "failed", title: "The cited visualization is unavailable" });
  });
  it("pages history toward a response outside the loaded window", async () => {
    const history = scriptedHistory([notLoaded, notLoaded, { ...notLoaded, message: "assistant" }]);
    await expect(history.run()).resolves.toEqual({ _tag: "found" });
    expect(history.loads).toBe(2);
  });

  it("opens every newer deferred turn fold on the first click", async () => {
    // The store opens at most two folds per untargeted jump, newest first.
    const folds = Array.from({ length: 42 }, (_, index) => `fold-${index}`);
    const row = (id: string, deferredTurn: boolean) => ({
      position: 0,
      visibility: "local",
      sourceThreadId: "thread-1",
      sourceItemId: id,
      item: deferredTurn
        ? {
            id,
            type: "command_execution",
            deferredWork: { cursor: id, itemCount: 160, lastOrdinal: 161, deferredTurn: true },
          }
        : { id, type: "assistant_message", messageId: "cited" },
    });
    let opened = 0;
    const thread = () =>
      ({
        projection: {
          visibleTurnItems: [
            ...folds.slice(0, folds.length - opened).map((id) => row(id, true)),
            ...(opened === folds.length ? [row("item-cited", false)] : []),
          ],
        },
      }) as unknown as NonNullable<Parameters<typeof citedThreadSnapshot>[0]["thread"]>;
    const history = {
      historyCursor: null,
      hasMoreHistory: false,
      loading: false,
      error: null,
      expanded: false,
      latestLocalTurnOrdinal: null,
    };
    let loads = 0;
    const outcome = await loadCitedHistory({
      signal: new AbortController().signal,
      readThread: async () =>
        citedThreadSnapshot({
          thread: thread(),
          history,
          status: "live",
          error: null,
          source: { kind: "message", id: "cited" },
        }),
      loadThrough: async () => {
        loads += 1;
        opened = Math.min(opened + 2, folds.length);
        return { _tag: "loaded" };
      },
    });
    expect(outcome).toEqual({ _tag: "found" });
    expect(loads).toBe(21);
  });

  it("stops a jump that opens no fold and finds nothing after the page budget", async () => {
    const history = scriptedHistory([{ ...notLoaded, deferredTurnFolds: 3 }]);
    await expect(history.run()).resolves.toMatchObject({
      _tag: "failed",
      title: "Could not load the cited response",
    });
    expect(history.loads).toBe(20);
  });

  it("reports an unavailable response once the thread has no more history", async () => {
    const history = scriptedHistory([notLoaded, { ...notLoaded, hasMoreHistory: false }]);
    await expect(history.run()).resolves.toMatchObject({
      _tag: "failed",
      title: "The cited response is unavailable",
    });
  });
});

describe("citedThreadSnapshot", () => {
  const settledHistory = {
    historyCursor: null,
    hasMoreHistory: false,
    loading: false,
    error: null,
    expanded: false,
    latestLocalTurnOrdinal: null,
  };
  const unloaded = {
    thread: null,
    history: settledHistory,
    status: "synchronizing",
    error: null,
    source: { kind: "message", id: "cited" },
  } satisfies Parameters<typeof citedThreadSnapshot>[0];

  it("treats loaded deferredTurn anchors as unloaded history for missing cited messages", () => {
    const threadWithAnchor = (deferredTurn: boolean) =>
      ({
        projection: {
          visibleTurnItems: [
            {
              position: 0,
              visibility: "local",
              sourceThreadId: "thread-1",
              sourceItemId: "item-work-1",
              item: {
                id: "item-work-1",
                type: "command_execution",
                deferredWork: {
                  cursor: "work-cursor",
                  itemCount: 160,
                  lastOrdinal: 161,
                  ...(deferredTurn ? { deferredTurn: true as const } : {}),
                },
              },
            },
          ],
        },
      }) as unknown as NonNullable<Parameters<typeof citedThreadSnapshot>[0]["thread"]>;

    expect(
      citedThreadSnapshot({
        ...unloaded,
        status: "live",
        thread: threadWithAnchor(true),
      }),
    ).toEqual({ message: null, hasMoreHistory: true, deferredTurnFolds: 1 });
    expect(
      citedThreadSnapshot({
        ...unloaded,
        status: "live",
        thread: threadWithAnchor(false),
      }),
    ).toEqual({ message: null, hasMoreHistory: false, deferredTurnFolds: 0 });
  });

  it("finds a visualization in completed tool output by attachment ID", () => {
    const thread = {
      environmentId: EnvironmentId.make("test"),
      projection: {
        visibleTurnItems: [
          {
            item: {
              type: "dynamic_tool",
              status: "completed",
              toolName: "mcp__t3_code__html_render",
              output: { htmlRender: { attachmentId: "chart.html", title: "Chart", height: 420 } },
            },
          },
        ],
      },
    } as unknown as NonNullable<Parameters<typeof citedThreadSnapshot>[0]["thread"]>;
    expect(
      citedThreadSnapshot({
        ...unloaded,
        thread,
        source: { kind: "html-render", id: "chart.html" },
      }),
    ).toMatchObject({ message: "assistant", hasMoreHistory: false });
    expect(
      citedThreadSnapshot({
        ...unloaded,
        thread,
        source: { kind: "html-render", id: "other.html" },
      }),
    ).toMatchObject({ message: null });
  });
});

describe("resolveCitationPhase", () => {
  const at = "2026-01-01T00:00:00Z";
  const messageId = MessageId.make("cited");
  const runId = RunId.make("run-1");
  const entry: TimelineEntry = {
    kind: "message",
    id: "cited-entry",
    createdAt: at,
    message: {
      id: messageId,
      role: "assistant",
      text: "Answer",
      runId,
      streaming: false,
      createdAt: at,
      updatedAt: at,
    },
  };
  const row = {
    kind: "message",
    id: "cited-row",
    message: entry.message,
  } as MessagesTimelineRow;
  const htmlEntry: TimelineEntry = {
    kind: "html-render",
    id: "chart-entry",
    createdAt: at,
    runId,
    htmlRender: { attachmentId: "chart.html", title: "Chart", height: 420 },
  };

  it("expands a folded visualization and pins its rendered row when ready", () => {
    const source = { kind: "html-render", id: "chart.html" } as const;
    expect(
      resolveCitationPhase({ history: { _tag: "found" }, source, entries: [htmlEntry], rows: [] }),
    ).toEqual({ _tag: "expanding" });
    expect(
      resolveCitationPhase({
        history: { _tag: "found" },
        source,
        entries: [htmlEntry],
        rows: [{ ...htmlEntry, id: "chart-row" } as MessagesTimelineRow],
      }),
    ).toEqual({ _tag: "ready", rowId: "chart-row" });
  });
  const phase = (input: {
    history?: "loading" | "found" | "failed";
    entries?: ReadonlyArray<TimelineEntry>;
    rows?: ReadonlyArray<MessagesTimelineRow>;
  }) =>
    resolveCitationPhase({
      history: { _tag: input.history ?? "loading" },
      source: { kind: "message", id: messageId },
      entries: input.entries ?? [],
      rows: input.rows ?? [],
    });

  it("expands the turn that folds the cited response", () => {
    expect(phase({ entries: [entry] })).toEqual({ _tag: "expanding" });
  });

  it("is ready once the cited response has a row, even before paging settles", () => {
    expect(phase({ entries: [entry], rows: [row] })).toEqual({
      _tag: "ready",
      rowId: "cited-row",
    });
  });
});
