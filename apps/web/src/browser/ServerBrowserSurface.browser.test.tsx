import type {
  createPreviewStreamClient,
  createPreviewFramePainter,
  PreviewStreamControl,
  PreviewStreamInput,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { ServerBrowserSurface } from "./ServerBrowserSurface";
import "~/index.css";

const mocks = vi.hoisted(() => ({
  access: {
    httpBase: "http://localhost/api/preview-stream",
    wsBase: "ws://localhost/api/preview-stream",
    query: {},
    credentials: true,
  },
  connect: vi.fn<typeof createPreviewStreamClient>(),
  painter: vi.fn<typeof createPreviewFramePainter>(),
  send: vi.fn<ReturnType<typeof createPreviewStreamClient>["send"]>(),
  stop: vi.fn(),
  setPaused: vi.fn<(paused: boolean) => void>(),
  setFrameCap: vi.fn<(maxWidth: number, maxHeight: number) => boolean>(),
}));

vi.mock(import("@t3tools/client-runtime/preview/server-browser-stream"), async (original) => ({
  ...(await original()),
  createPreviewStreamClient: mocks.connect,
  createPreviewFramePainter: mocks.painter,
}));
vi.mock(import("~/state/previewStream"), () => ({
  usePreviewStreamAccess: () => mocks.access,
  refreshPreviewStreamAccess: vi.fn(),
}));

function setup() {
  mocks.connect.mockReset().mockReturnValue({
    send: mocks.send,
    stop: mocks.stop,
    setPaused: mocks.setPaused,
    setFrameCap: mocks.setFrameCap,
  });
  mocks.send.mockReset().mockReturnValue(true);
  mocks.stop.mockReset();
  mocks.setPaused.mockReset();
  mocks.setFrameCap.mockReset().mockReturnValue(true);
  mocks.painter.mockReset().mockImplementation((_canvas, onPainted) => ({
    paint: () => onPainted?.(),
    stop: () => undefined,
  }));
}

function Harness({ interactive }: { readonly interactive: boolean }) {
  return (
    <div data-testid="browser-container" style={{ width: 320, height: 240 }}>
      <ServerBrowserSurface
        environmentId={EnvironmentId.make("passive-browser")}
        threadId="thread"
        tabId="tab"
        visible
        followSize={false}
        interactive={interactive}
        className="size-full"
      />
    </div>
  );
}

describe("view-only server browser", () => {
  it("uses a passive stream and restores page input when opened interactively", async () => {
    setup();
    await using screen = await render(<Harness interactive={false} />);
    await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled());
    expect(mocks.connect.mock.lastCall?.[0].interactive).toBe(false);
    const textarea = screen.container.querySelector("textarea")!;
    await userEvent.click(screen.getByTestId("browser-container"));
    textarea.focus();
    await userEvent.keyboard("hello");
    expect(document.activeElement).not.toBe(textarea);
    expect(mocks.send).not.toHaveBeenCalled();

    await screen.rerender(<Harness interactive />);
    await vi.waitFor(() => expect(mocks.connect.mock.lastCall?.[0].interactive).toBe(true));
    const events = mocks.connect.mock.lastCall![1];
    await act(() => {
      events.onViewport({ width: 320, height: 240 });
      events.onFrame(new ArrayBuffer(0));
      events.onControl?.({ canOperate: true, controller: "you", generation: 1, dialog: null });
    });
    textarea.focus();
    await userEvent.keyboard("a");
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ type: "key", key: "a" }));
  });
});

async function renderSurface(controller: PreviewStreamControl["controller"] = "you") {
  setup();
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(await render(<Harness interactive />));
  const canvas = screen.container.querySelector("canvas");
  if (!canvas) throw new Error("The surface did not render its canvas.");
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled());
  await act(() =>
    mocks.connect.mock.lastCall![1].onControl?.({
      canOperate: true,
      controller,
      generation: 1,
      dialog: null,
    }),
  );
  mocks.send.mockClear();
  const input = screen.container.querySelector("textarea")!;
  return Object.assign(stack.move(), { canvas, input, screen });
}

const keys = () =>
  mocks.send.mock.calls.map(([input]) => input).filter((input) => input.type === "key");

it("moves browser keyboard focus to the HTTP sign-in prompt", async () => {
  setup();
  await using surface = await renderSurface("you");
  const { screen, input } = surface;
  input.focus();
  const handlers = mocks.connect.mock.lastCall![1];
  await act(() =>
    handlers.onControl?.({
      canOperate: true,
      controller: "you",
      generation: 1,
      dialog: {
        type: "auth",
        message: "Sign in to the preview",
        defaultValue: "",
        authChallengeId: "test-challenge",
      },
    }),
  );
  await expect.element(screen.getByRole("textbox", { name: "Username" })).toHaveFocus();
  await userEvent.keyboard("tester");
  expect(keys()).toEqual([]);
});

describe("ServerBrowserSurface clipboard commands", () => {
  it("sends a native Copy or Cut menu command to the page once", async () => {
    await using surface = await renderSurface("you");
    const { input, canvas } = surface;
    // Chromium runs a script Copy or Cut only during a user gesture, as a menu click is.
    await userEvent.click(canvas);
    input.focus();
    mocks.send.mockClear();

    // Like Electron's webContents.copy(): the browser's Copy command, with no key.
    expect(document.execCommand("copy")).toBe(true);
    expect(keys()).toEqual([
      { type: "key", action: "down", key: "c", code: "KeyC", keyCode: 67, modifiers: 2 },
      { type: "key", action: "up", key: "c", code: "KeyC", keyCode: 67, modifiers: 2 },
    ]);

    mocks.send.mockClear();
    expect(document.execCommand("cut")).toBe(true);
    expect(input.value).toBe("\u200b");
    expect(keys()).toEqual([
      { type: "key", action: "down", key: "x", code: "KeyX", keyCode: 88, modifiers: 2 },
      { type: "key", action: "up", key: "x", code: "KeyX", keyCode: 88, modifiers: 2 },
    ]);
  });

  it("sends a keyboard Copy or Cut once and leaves menu Copy working after any shortcut", async () => {
    await using surface = await renderSurface("you");
    const { input, canvas } = surface;
    await userEvent.click(canvas);
    input.focus();
    const prevented: boolean[] = [];
    const onKeyDown = (event: KeyboardEvent) => {
      if (/^[cx]$/i.test(event.key)) prevented.push(event.defaultPrevented);
    };
    window.addEventListener("keydown", onKeyDown);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", onKeyDown) };

    // An unprevented copy or cut key also makes the browser fire copy or cut: here Chromium's
    // Ctrl key binding, on macOS Electron's menu after the Meta keyup.
    for (const [shortcut, cancels] of [
      ["{Control>}x{/Control}", true],
      ["{Control>}c{/Control}", true],
      ["{Meta>}{x>}{/Meta}{/x}", true],
      ["{Control>}{Shift>}c{/Shift}{/Control}", false],
      ["{Control>}{Alt>}x{/Alt}{/Control}", false],
    ] as const) {
      mocks.send.mockClear();
      prevented.length = 0;
      await userEvent.keyboard(shortcut);
      expect(prevented, shortcut).toEqual([cancels]);
      expect(keys().filter((key) => /^[cx]$/i.test(key.key)).length, shortcut).toBe(2);
      expect(input.value).toBe("\u200b");

      mocks.send.mockClear();
      expect(document.execCommand("copy")).toBe(true);
      expect(keys(), shortcut).toEqual([
        { type: "key", action: "down", key: "c", code: "KeyC", keyCode: 67, modifiers: 2 },
        { type: "key", action: "up", key: "c", code: "KeyC", keyCode: 67, modifiers: 2 },
      ]);
    }
  });

  it("sends nothing when another viewer controls the page", async () => {
    await using surface = await renderSurface("another-viewer");
    const { input } = surface;

    expect(
      input.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true })),
    ).toBe(false);
    expect(
      input.dispatchEvent(new ClipboardEvent("cut", { bubbles: true, cancelable: true })),
    ).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

const mouseUp = (canvas: HTMLCanvasElement, button: number) => {
  const event = new MouseEvent("mouseup", { button, bubbles: true, cancelable: true });
  canvas.dispatchEvent(event);
  return event;
};

describe("ServerBrowserSurface", () => {
  it("routes mouse thumb buttons to the preview's history instead of the app", async () => {
    await using surface = await renderSurface();
    const { canvas } = surface;

    expect(mouseUp(canvas, 3).defaultPrevented).toBe(true);
    expect(mouseUp(canvas, 4).defaultPrevented).toBe(true);
    expect(mocks.send.mock.calls).toEqual([
      [{ type: "history", delta: -1 }],
      [{ type: "history", delta: 1 }],
    ]);
  });

  it("leaves other mouse buttons alone", async () => {
    await using surface = await renderSurface();
    const { canvas } = surface;

    expect(mouseUp(canvas, 0).defaultPrevented).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("does not forward thumb-button presses to the page", async () => {
    await using surface = await renderSurface();
    const { canvas } = surface;
    canvas.width = 400;
    canvas.height = 300;
    // Synthetic pointers have no active pointer id to capture.
    canvas.setPointerCapture = () => undefined;
    mocks.painter.mock.lastCall?.[1]?.();
    mocks.connect.mock.lastCall?.[1].onViewport({ width: 400, height: 300 });
    mocks.connect.mock.lastCall?.[1].onControl?.({
      canOperate: true,
      controller: "you",
      generation: 1,
      dialog: null,
    });
    const { left, top } = canvas.getBoundingClientRect();
    const press = (type: "pointerdown" | "pointerup", button: number) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          button,
          buttons: type === "pointerdown" ? 1 << button : 0,
          clientX: left + 10,
          clientY: top + 10,
          pointerType: "mouse",
          bubbles: true,
        }),
      );
    const mouseInputs = () => mocks.send.mock.calls.filter(([input]) => input.type === "mouse");

    for (const button of [3, 4]) {
      press("pointerdown", button);
      press("pointerup", button);
    }
    expect(mouseInputs()).toEqual([]);

    press("pointerdown", 0);
    expect(mouseInputs()).not.toEqual([]);
  });
});

describe("ServerBrowserSurface page copies without the async clipboard", () => {
  it("puts text the page copied on the clipboard over plain http", async () => {
    await using _surface = await renderSurface("you");
    const handlers = mocks.connect.mock.calls.at(-1)![1];
    // Insecure origins (a LAN or tailnet address over plain http) have no async clipboard.
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    using _restore = {
      [Symbol.dispose]: () => Reflect.deleteProperty(navigator, "clipboard"),
    };
    const copied: string[] = [];
    using _execCommand = vi.spyOn(document, "execCommand").mockImplementation(() => {
      copied.push((document.activeElement as HTMLTextAreaElement).value);
      return true;
    });

    await act(() => handlers.onClipboard?.("copied from the page"));
    await vi.waitFor(() => expect(copied).toEqual(["copied from the page"]));
  });
});

describe("ServerBrowserSurface frames", () => {
  it("reports a connected stream that never delivers a frame until one arrives", async () => {
    setup();
    const onNoFrames = vi.fn();
    const container = document.createElement("div");
    container.style.cssText = "width: 400px; height: 300px; display: flex;";
    await using _screen = await render(
      <ServerBrowserSurface
        environmentId={EnvironmentId.make("environment-frames")}
        threadId="thread-frames"
        tabId="tab-frames"
        visible
        followSize={false}
        onNoFrames={onNoFrames}
        className="flex-1"
      />,
      { container },
    );
    await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled());
    using _timers = fakeTimers();
    const handlers = mocks.connect.mock.calls.at(-1)![1];
    await act(() => handlers.onConnectedChange(true));
    await act(() => vi.advanceTimersByTime(9_999));
    expect(onNoFrames).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await act(() => vi.advanceTimersByTime(1));
    expect(onNoFrames).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not drawing it");

    await act(() => mocks.painter.mock.lastCall?.[1]?.());
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("pauses frame streaming while document.hidden is true without detaching the viewer", async () => {
    setup();
    let hidden = false;
    using _hidden = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const onNoFrames = vi.fn();
    const container = document.createElement("div");
    container.style.cssText = "width: 400px; height: 300px; display: flex;";
    await using _screen = await render(
      <ServerBrowserSurface
        environmentId={EnvironmentId.make("environment-hidden")}
        threadId="thread-hidden"
        tabId="tab-hidden"
        visible
        followSize={false}
        onNoFrames={onNoFrames}
        className="flex-1"
      />,
      { container },
    );
    await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(1));
    expect(mocks.connect.mock.calls[0]?.[0]).toMatchObject({ paused: false });
    expect(mocks.stop).not.toHaveBeenCalled();

    using _timers = fakeTimers();
    const handlers = mocks.connect.mock.calls.at(-1)![1];
    await act(() => handlers.onConnectedChange(true));

    hidden = true;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.stop).not.toHaveBeenCalled();
    expect(mocks.setPaused).toHaveBeenLastCalledWith(true);

    // Pausing while hidden must not report stalled frames.
    await act(() => vi.advanceTimersByTime(15_000));
    expect(onNoFrames).not.toHaveBeenCalled();

    hidden = false;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.setPaused).toHaveBeenLastCalledWith(false);

    // Once resumed without a painted frame, the no-frame timeout arms again.
    await act(() => vi.advanceTimersByTime(10_000));
    expect(onNoFrames).toHaveBeenCalledOnce();
  });

  it("releases held mouse buttons and keys before pausing when document becomes hidden", async () => {
    setup();
    let hidden = false;
    using _hidden = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    await using surface = await renderSurface("you");
    const { input, canvas } = surface;
    canvas.width = 400;
    canvas.height = 300;
    // Synthetic pointers have no active pointer id to capture.
    canvas.setPointerCapture = () => undefined;
    const handlers = mocks.connect.mock.calls.at(-1)![1];
    await act(() => {
      mocks.painter.mock.lastCall?.[1]?.();
      handlers.onViewport({ width: 400, height: 300 });
    });

    const rect = canvas.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    const dragX = startX + 20;
    const dragY = startY + 10;

    let sentAtPause: PreviewStreamInput[] = [];
    mocks.setPaused.mockImplementation((paused) => {
      if (paused) sentAtPause = mocks.send.mock.calls.map(([entry]) => entry);
    });

    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 0,
        buttons: 1,
        clientX: startX,
        clientY: startY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointermove", {
        buttons: 1,
        clientX: dragX,
        clientY: dragY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Shift",
        code: "ShiftLeft",
        keyCode: 16,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    const downEvent = mocks.send.mock.calls
      .map(([entry]) => entry)
      .find(
        (entry): entry is Extract<PreviewStreamInput, { type: "mouse" }> =>
          entry.type === "mouse" && entry.action === "down",
      );
    expect(downEvent).toMatchObject({ type: "mouse", action: "down", button: "left", buttons: 1 });

    hidden = true;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(mocks.setPaused).toHaveBeenLastCalledWith(true);
    expect(mocks.send.mock.calls.map(([entry]) => entry)).toEqual(sentAtPause);
    const moveIndex = sentAtPause.findIndex(
      (entry) => entry.type === "mouse" && entry.action === "move",
    );
    const moveBeforePause = sentAtPause[moveIndex] as
      | Extract<PreviewStreamInput, { type: "mouse" }>
      | undefined;
    expect(moveBeforePause).toBeDefined();
    expect(moveBeforePause?.x).not.toBe(downEvent?.x);
    const mouseUpIndex = sentAtPause.findIndex(
      (entry) =>
        entry.type === "mouse" &&
        entry.action === "up" &&
        entry.x === moveBeforePause?.x &&
        entry.y === moveBeforePause?.y &&
        entry.button === "left" &&
        entry.buttons === 0 &&
        entry.clickCount === 1 &&
        entry.modifiers === 0,
    );
    expect(mouseUpIndex).toBeGreaterThan(moveIndex);
    expect(sentAtPause.filter((entry) => entry.type === "key" && entry.action === "up")).toEqual([
      {
        type: "key",
        action: "up",
        key: "Shift",
        code: "ShiftLeft",
        keyCode: 16,
        modifiers: 0,
      },
    ]);

    // Returning and releasing the physical button after hiding must not emit a duplicate mouse-up.
    mocks.send.mockClear();
    hidden = false;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    canvas.dispatchEvent(
      new PointerEvent("pointerup", {
        button: 0,
        buttons: 0,
        clientX: dragX,
        clientY: dragY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    expect(mocks.send.mock.calls.map(([entry]) => entry)).toEqual([]);

    // Chorded presses release every held button before pausing.
    sentAtPause = [];
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 0,
        buttons: 1,
        clientX: startX,
        clientY: startY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointermove", {
        buttons: 3,
        clientX: dragX,
        clientY: dragY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    hidden = true;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.send.mock.calls.map(([entry]) => entry)).toEqual(sentAtPause);
    expect(sentAtPause.filter((entry) => entry.type === "mouse" && entry.action === "up")).toEqual([
      {
        type: "mouse",
        action: "up",
        x: moveBeforePause!.x,
        y: moveBeforePause!.y,
        button: "left",
        buttons: 2,
        clickCount: 1,
        modifiers: 0,
      },
      {
        type: "mouse",
        action: "up",
        x: moveBeforePause!.x,
        y: moveBeforePause!.y,
        button: "right",
        buttons: 0,
        clickCount: 1,
        modifiers: 0,
      },
    ]);
  });

  it("retains dialog drafts across reconnects only when the dialog instance ID matches", async () => {
    await using surface = await renderSurface("you");
    const { screen } = surface;

    const authDialog = {
      dialogId: "dialog-auth-1",
      type: "auth",
      message: "Sign in to preview",
      defaultValue: "",
      authChallengeId: "auth-1",
    };
    const emitControl = async (dialog: PreviewStreamControl["dialog"]) => {
      const handlers = mocks.connect.mock.calls.at(-1)![1];
      await act(() =>
        handlers.onControl?.({ canOperate: true, controller: "you", generation: 1, dialog }),
      );
    };
    const reconnect = async () => {
      const handlers = mocks.connect.mock.calls.at(-1)![1];
      await act(() => handlers.onConnectedChange(false));
      await act(() => handlers.onConnectedChange(true));
    };

    await emitControl(authDialog);
    await userEvent.fill(screen.getByRole("textbox", { name: "Username" }), "alice");
    await userEvent.fill(screen.getByLabelText("Password"), "s3cr3t");

    // Reconnecting while the same auth challenge is still open keeps the draft.
    await reconnect();
    await emitControl(authDialog);
    await expect.element(screen.getByRole("textbox", { name: "Username" })).toHaveValue("alice");
    await expect.element(screen.getByLabelText("Password")).toHaveValue("s3cr3t");

    // A different auth challenge resets both username and password.
    await emitControl({ ...authDialog, dialogId: "dialog-auth-2", authChallengeId: "auth-2" });
    await expect.element(screen.getByRole("textbox", { name: "Username" })).toHaveValue("");
    await expect.element(screen.getByLabelText("Password")).toHaveValue("");

    // JS prompt drafts survive reconnects only for the same dialogId.
    const promptDialog = {
      dialogId: "dialog-prompt-1",
      type: "prompt",
      message: "Enter token",
      defaultValue: "initial",
    };
    await emitControl(promptDialog);
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("initial");
    await userEvent.fill(screen.getByRole("textbox", { name: "Dialog response" }), "draft-token");

    await reconnect();
    await emitControl(promptDialog);
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("draft-token");

    // A second prompt with identical message/defaultValue but a new dialogId must NOT inherit the old draft.
    await reconnect();
    await emitControl({ ...promptDialog, dialogId: "dialog-prompt-2" });
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("initial");

    // A prompt without a dialog instance ID never inherits an earlier draft across reconnects,
    // but keeps its draft when control state re-emits on the same connection for an older server.
    const legacyPrompt = { type: "prompt", message: "Enter token", defaultValue: "initial" };
    await userEvent.fill(screen.getByRole("textbox", { name: "Dialog response" }), "draft-two");
    await reconnect();
    await emitControl(legacyPrompt);
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("initial");

    await userEvent.fill(screen.getByRole("textbox", { name: "Dialog response" }), "legacy-draft");
    await emitControl(legacyPrompt);
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("legacy-draft");

    await emitControl({ type: "prompt", message: "Enter backup code", defaultValue: "other" });
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("other");

    await userEvent.fill(screen.getByRole("textbox", { name: "Dialog response" }), "other-draft");
    await reconnect();
    await emitControl({ type: "prompt", message: "Enter backup code", defaultValue: "other" });
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("other");
  });
});

async function growPanel(screen: Awaited<ReturnType<typeof renderSurface>>["screen"]) {
  // Created after the surface's observer, so it is told of the new size after the surface.
  let observed = 0;
  const observer = new ResizeObserver(() => observed++);
  observer.observe(screen.container.querySelector("canvas")!.parentElement!);
  await vi.waitFor(() => expect(observed).toBe(1));
  const panel = screen.getByTestId("browser-container").element() as HTMLElement;
  panel.style.width = "800px";
  panel.style.height = "600px";
  await vi.waitFor(() => expect(observed).toBe(2));
  observer.disconnect();
  await act(() => vi.advanceTimersByTime(1_000));
}

describe("ServerBrowserSurface frame cap", () => {
  it("keeps its stream connection, and the control it holds, when the panel grows", async () => {
    using _timers = fakeTimers({ shouldAdvanceTime: true });
    await using surface = await renderSurface("you");
    const { screen } = surface;
    await act(() => vi.advanceTimersByTime(1_000));
    expect(mocks.connect).toHaveBeenCalledOnce();

    await growPanel(screen);

    expect(mocks.stop).not.toHaveBeenCalled();
    expect(mocks.connect).toHaveBeenCalledOnce();
    expect(mocks.setFrameCap).toHaveBeenCalledOnce();
  });

  it("reconnects with the larger cap when the server cannot change it in place", async () => {
    using _timers = fakeTimers({ shouldAdvanceTime: true });
    await using surface = await renderSurface("you");
    const { screen } = surface;
    await act(() => vi.advanceTimersByTime(1_000));
    expect(mocks.connect).toHaveBeenCalledOnce();

    mocks.setFrameCap.mockReturnValue(false);
    await growPanel(screen);

    expect(mocks.stop).toHaveBeenCalledOnce();
    expect(mocks.connect).toHaveBeenCalledTimes(2);
    const [[first], [second]] = mocks.connect.mock.calls as unknown as [
      [{ maxWidth: number; maxHeight: number }],
      [{ maxWidth: number; maxHeight: number }],
    ];
    expect(second.maxWidth).toBeGreaterThan(first.maxWidth);
    expect(second.maxHeight).toBeGreaterThan(first.maxHeight);
  });
});
