import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type AuthEnvironmentScope,
  type EditorId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { dismissContextMenu, showContextMenuFallback } from "../contextMenuFallback";
import { observeMobileSidebarSwipe } from "../lib/mobileSidebarSwipe";
import { useRightPanelStore } from "../rightPanelStore";

const state = vi.hoisted(() => ({
  allowed: true,
  listeners: new Set<() => void>(),
  openEditor: vi.fn(),
  link: vi.fn(),
  unlink: vi.fn(),
  search: vi.fn(),
  choose: vi.fn(),
  openFile: vi.fn(),
  openExternal: vi.fn(),
  copy: vi.fn(),
  download: vi.fn(),
  pullRequests: [] as ThreadPullRequestLink[],
}));

vi.mock(import("../state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: (() => state.search) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => {
  const { threadEnvironment } = await import("../state/threads");
  return {
    ...(await original()),
    useAtomCommand: ((command: unknown) =>
      command === threadEnvironment.linkPullRequest
        ? state.link
        : command === threadEnvironment.unlinkPullRequest
          ? state.unlink
          : state.openEditor) as never,
  };
});
vi.mock(import("../state/session"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const readEnvironmentScope = (id: EnvironmentId | null, scope: AuthEnvironmentScope) =>
    id !== null &&
    (scope !== AuthOrchestrationOperateScope || id !== threadRef.environmentId || state.allowed);
  return {
    ...(await original()),
    readEnvironmentScope,
    useEnvironmentScope: (id: EnvironmentId | null, scope: AuthEnvironmentScope) =>
      useSyncExternalStore(
        (listener) => {
          state.listeners.add(listener);
          return () => state.listeners.delete(listener);
        },
        () => readEnvironmentScope(id, scope),
      ),
  };
});
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make(() => serverConfig);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => config) as never },
    environmentServerConfigsAtom: Atom.make(
      () => new Map([[threadRef.environmentId, serverConfig]]),
    ) as never,
  };
});
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: (() => ({ pullRequests: state.pullRequests })) as never,
  useProjects: (() => [{ id: projectId, environmentId: threadRef.environmentId }]) as never,
}));
vi.mock(import("../remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
vi.mock(import("../hooks/useLocalStorage"), async (original) => ({
  ...(await original()),
  useLocalStorage: (() => ["vscode", vi.fn()]) as never,
  getLocalStorageItem: (() => "vscode") as never,
}));
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () =>
    ({
      contextMenu: { show: state.choose },
      shell: { openExternal: state.openExternal },
    }) as never,
}));
vi.mock(import("../hooks/useFileMetadata"), async (original) => ({
  ...(await original()),
  useFileMetadata: ((_id: unknown, path: string) =>
    path.includes("user.ts")
      ? null
      : { kind: path.includes("src") ? "directory" : "file" }) as never,
}));
vi.mock(import("./files/useFileDownload"), () => ({ useFileDownload: () => state.download }));
vi.mock(import("../env"), async (original) => ({ ...(await original()), isElectron: true }));
// Desktop can forward this environment's ports: it runs on another machine.
vi.mock(import("../state/portForwards"), async (original) => ({
  ...(await original()),
  canForwardPorts: () => true,
  useForwardLocality: () => "remote" as const,
  usePortForwards: () => [],
  forwardPort: (async (environmentId: string, remotePort: number) => ({
    environmentId,
    remotePort,
    localPort: 45000,
  })) as never,
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => ({
    connection: { phase: "connected" },
    entry: { target: { _tag: "BearerConnectionTarget", connectionId: "saved:remote" } },
    serverConfig: null,
  })) as never,
}));
vi.mock(import("@t3tools/client-runtime/change-request-links"), async (original) => ({
  ...(await original()),
  resolvePullRequestPreviewTarget: () => null,
  findProjectForChangeRequest: ((projects: readonly { id: ProjectId }[]) => projects[0]) as never,
}));

import ChatMarkdown from "./ChatMarkdown";

const threadRef = {
  environmentId: EnvironmentId.make("selected"),
  threadId: ThreadId.make("thread"),
};
const projectId = ProjectId.make("project");
const linkedPullRequest: ThreadPullRequestLink = {
  host: "github.com",
  repository: "example/repo",
  number: 42,
  url: "https://github.com/example/repo/pull/42",
  source: "manual",
  linkedAt: "2026-09-08T00:00:00.000Z",
  snapshot: null,
  stack: null,
};
const serverConfig = {
  availableEditors: ["vscode", "file-manager"] as readonly EditorId[],
  shellRevealInFileManager: true,
  shellRevealInFileManagerKind: "xdg-open",
  environment: { platform: { os: "linux" }, capabilities: {} },
};

function setup() {
  using stack = new DisposableStack();
  state.allowed = true;
  state.listeners.clear();
  state.pullRequests = [];
  state.openEditor.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.link.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.unlink.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.search.mockReset().mockResolvedValue(AsyncResult.success({ entries: [] }));
  state.choose.mockReset().mockResolvedValue(null);
  state.openFile.mockReset();
  state.openExternal.mockReset().mockResolvedValue(undefined);
  state.copy.mockReset().mockResolvedValue(undefined);
  state.download.mockReset();
  const { openFile } = useRightPanelStore.getState();
  useRightPanelStore.setState({ openFile: state.openFile });
  stack.defer(() => useRightPanelStore.setState({ openFile }));
  stack.use(vi.spyOn(navigator.clipboard, "writeText").mockImplementation(state.copy));
  stack.use(
    vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      const item = items[0]!;
      await state.copy(await (await item.getType("text/plain")).text());
    }),
  );
  return stack.move();
}

async function renderMarkdown(text: string) {
  const screen = await render(<ChatMarkdown cwd="/work" threadRef={threadRef} text={text} />);
  const anchor = () => screen.container.querySelector("a")!;
  return Object.assign(screen, {
    anchor,
    openContextMenu: () =>
      act(async () => {
        anchor().dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
          }),
        );
      }),
  });
}

function offeredActions() {
  return state.choose.mock.lastCall![0].map((item: { id: string }) => item.id);
}

async function setAllowed(allowed: boolean) {
  await act(async () => {
    state.allowed = allowed;
    for (const listener of state.listeners) listener();
  });
}

it("removes host actions after revocation while keeping file preview and copying", async () => {
  using _setup = setup();
  await using screen = await renderMarkdown("[Readme](docs/readme.md)");
  await screen.openContextMenu();
  expect(offeredActions()).toEqual(["open", "reveal", "download", "copy-relative", "copy-full"]);
  await setAllowed(false);
  state.choose.mockResolvedValue("download");
  await screen.openContextMenu();
  expect(offeredActions()).toEqual(["download", "copy-relative", "copy-full"]);
  expect(state.download).toHaveBeenCalledWith("/work", "/work/docs/readme.md");
  state.choose.mockResolvedValue("copy-full");
  await screen.openContextMenu();
  await vi.waitFor(() => expect(state.copy).toHaveBeenCalledWith("/work/docs/readme.md"));
  await act(async () => screen.anchor().click());
  expect(state.openFile).toHaveBeenCalledWith(threadRef, "docs/readme.md", undefined);
  expect(state.openEditor).not.toHaveBeenCalled();
});

it("keeps the authored path menu open whichever arrives first, hold or contextmenu", async () => {
  using _setup = setup();
  state.choose.mockImplementation(showContextMenuFallback);
  using _menu = { [Symbol.dispose]: () => dismissContextMenu() };
  await using screen = await renderMarkdown(
    '`tmp/pm.log` and :codex-file-citation{path="lib/pm.log" line_range_start="3"}',
  );
  screen.container.dataset.slot = "sidebar-wrapper";
  using _swipe = {
    [Symbol.dispose]: observeMobileSidebarSwipe(document, { open: false, onOpenChange: vi.fn() }),
  };
  using _timers = fakeTimers();
  const chips = screen.container.querySelectorAll("a.chat-markdown-file-link");
  expect(chips).toHaveLength(2);
  for (const [index, path] of ["tmp/pm.log", "lib/pm.log"].entries()) {
    const chip = chips[index]!;
    const touch = new Touch({ identifier: 1, target: chip, clientX: 16, clientY: 80 });
    const nativeMenu = () =>
      chip.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
      );
    await act(() => {
      const start = new TouchEvent("touchstart", {
        bubbles: true,
        cancelable: true,
        touches: [touch],
      });
      chip.dispatchEvent(start);
      expect(start.defaultPrevented).toBe(true);
      if (index === 0) nativeMenu();
      vi.advanceTimersByTime(600);
      if (index === 1) nativeMenu();
      chip.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [touch] }));
      chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(state.choose).toHaveBeenCalledTimes(index + 1);
    expect(document.querySelector("[data-context-menu]")?.textContent).toContain(path);
    expect(state.openFile).not.toHaveBeenCalled();
    await act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(document.querySelector("[data-context-menu]")).toBeNull();
  }
  const chip = chips[0]!;
  const touch = new Touch({ identifier: 1, target: chip, clientX: 16, clientY: 80 });
  await act(() => {
    chip.dispatchEvent(
      new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [touch] }),
    );
    chip.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [touch] }));
  });
  expect(state.openFile).toHaveBeenCalledTimes(1);
});

it("cancels a pending file menu when a second finger touches outside the chip", async () => {
  using _setup = setup();
  await using screen = await renderMarkdown("`tmp/pm.log`");
  using _timers = fakeTimers();
  const chip = screen.anchor();
  const first = new Touch({ identifier: 1, target: chip, clientX: 40, clientY: 80 });
  const second = new Touch({ identifier: 2, target: document.body, clientX: 150, clientY: 110 });
  await act(() => {
    chip.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [first] }));
    document.body.dispatchEvent(
      new TouchEvent("touchstart", { bubbles: true, touches: [first, second] }),
    );
    vi.advanceTimersByTime(600);
    chip.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [first] }));
  });
  expect(state.choose).not.toHaveBeenCalled();
  expect(state.openFile).not.toHaveBeenCalled();
});

it("copies a file link path over plain http, which has no async clipboard", async () => {
  using _setup = setup();
  await using screen = await renderMarkdown("[Readme](docs/readme.md)");
  const original = Object.getOwnPropertyDescriptor(Navigator.prototype, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  const copied: string[] = [];
  const execCommand = vi.spyOn(document, "execCommand").mockImplementation(() => {
    copied.push((document.activeElement as HTMLTextAreaElement).value);
    return true;
  });
  try {
    state.choose.mockResolvedValue("copy-full");
    await screen.openContextMenu();
    await vi.waitFor(() => expect(copied).toEqual(["/work/docs/readme.md"]));
    expect(execCommand).toHaveBeenCalledWith("copy");
  } finally {
    execCommand.mockRestore();
    Reflect.deleteProperty(navigator, "clipboard");
    if (original) Object.defineProperty(Navigator.prototype, "clipboard", original);
  }
});

it.each(["link-to-thread"])("rechecks %s after a native context menu returns", async (action) => {
  using _setup = setup();
  state.pullRequests = action === "unlink-from-thread" ? [linkedPullRequest] : [];
  const command = action === "link-to-thread" ? state.link : state.unlink;
  let choose: (action: string) => void = () => {
    throw new Error("Menu not opened");
  };
  state.choose.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        choose = resolve;
      }),
  );
  await using screen = await renderMarkdown(`[Review](${linkedPullRequest.url})`);
  await screen.openContextMenu();
  expect(offeredActions()).toContain(action);
  await act(async () => {
    state.allowed = false;
    choose(action);
  });
  expect(command).not.toHaveBeenCalled();

  await setAllowed(true);
  state.choose.mockResolvedValue(action);
  await screen.openContextMenu();
  await vi.waitFor(() =>
    expect(command).toHaveBeenCalledExactlyOnceWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({
        threadId: threadRef.threadId,
        repository: "example/repo",
        number: 42,
      }),
    }),
  );
});

it("opens a remote environment's localhost link in the system browser through a forward", async () => {
  using _setup = setup();
  await using screen = await renderMarkdown("[App](http://localhost:3000/docs?x=1#top)");
  // Keeps the test page from following the link; React's handlers run before this.
  const stopNavigation = (event: Event) => event.preventDefault();
  window.addEventListener("click", stopNavigation);
  try {
    await userEvent.click(screen.anchor(), { modifiers: ["ControlOrMeta"] });
  } finally {
    window.removeEventListener("click", stopNavigation);
  }
  await vi.waitFor(() =>
    expect(state.openExternal).toHaveBeenCalledWith("http://localhost:45000/docs?x=1#top"),
  );
  expect(state.openExternal).not.toHaveBeenCalledWith("http://localhost:3000/docs?x=1#top");
});
