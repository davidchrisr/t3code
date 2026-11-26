import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  applyTerminalAttachStreamEvent,
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  nextTerminalAttachSeedState,
} from "@t3tools/client-runtime/state/terminal";
import { synchronizeTerminalSession } from "../../components/ThreadTerminalDrawer";

import { GhosttyTerminalCore, type GhosttyCell, type GhosttyRow } from "./core";
import {
  advanceTerminalSelectionClickSequence,
  applyTerminalCopyEvent,
  clearPrimedTerminalCopyInput,
  isTerminalCompositionKey,
  isTerminalCopyShortcut,
  primeTerminalCopyInput,
  resolveTerminalMouseData,
  terminalLinkAtPositionWithRange,
  terminalContentOriginY,
  terminalSelectionAutoscrollRows,
  terminalWheelDeltaRows,
  GhosttyTerminalSurface,
  type GhosttyTerminalSurfaceOptions,
} from "./surface";

vi.mock("./vendor/ghostty-vt.wasm?url", async () => ({
  default: (await import("./vendor/ghostty-vt.wasm?inline")).default,
}));
vi.mock("./vendor/ghostty-write-pty.wasm?url&no-inline", async () => ({
  default: (await import("./vendor/ghostty-write-pty.wasm?inline")).default,
}));

describe("GhosttyTerminalSurface visibility", () => {
  const surfaces = new Set<GhosttyTerminalSurface>();

  function key(
    surface: GhosttyTerminalSurface,
    key: string,
    code: string,
    modifiers: Partial<
      Pick<
        KeyboardEvent,
        | "altKey"
        | "ctrlKey"
        | "metaKey"
        | "shiftKey"
        | "isComposing"
        | "repeat"
        | "keyCode"
        | "getModifierState"
      >
    > = {},
    type = "keydown",
    target: EventTarget = surface.input,
  ) {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      key,
      code,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
      repeat: false,
      keyCode: 0,
      getModifierState: () => false,
      ...modifiers,
    });
    target.dispatchEvent(event);
    return event;
  }

  function createHarness({ touch = false } = {}) {
    vi.useFakeTimers();
    vi.stubGlobal(
      "KeyboardEvent",
      class extends Event {
        constructor(
          type: string,
          private readonly init: KeyboardEventInit,
        ) {
          super(type, init);
          Object.assign(this, {
            altKey: false,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            repeat: false,
            isComposing: false,
            ...init,
          });
        }
        getModifierState(modifier: string) {
          return modifier === "CapsLock"
            ? this.init.modifierCapsLock === true
            : modifier === "NumLock" && this.init.modifierNumLock === true;
        }
      },
    );
    const frames = new Map<number, FrameRequestCallback>();
    const resizeTargets = new Map<(entries: { target: Element }[]) => void, Set<Element>>();
    const paint = vi.fn((_operation: string, _args: ReadonlyArray<unknown>) => {});
    const buttons: TerminalTestElement[] = [];
    let frameId = 0;
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });

    class TerminalTestElement extends EventTarget {
      style: Record<string, string> = {};
      parentElement: TerminalTestElement | null = null;
      clientWidth = 168;
      clientHeight = 104;
      offsetWidth = 140;
      offsetHeight = 44;
      width = 300;
      height = 150;
      value = "";
      selectionStart = 0;
      selectionEnd = 0;
      textContent = "";
      hidden = false;
      readOnly = false;
      children: TerminalTestElement[] = [];
      attributes = new Map<string, string>();
      private readonly captures = new Set<number>();

      setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
      }
      append(...children: TerminalTestElement[]) {
        this.children.push(...children);
        for (const child of children) child.parentElement = this;
      }
      replaceChildren(...children: TerminalTestElement[]) {
        for (const child of this.children) child.parentElement = null;
        this.children = [];
        this.append(...children);
      }
      remove() {
        this.parentElement = null;
      }
      getContext() {
        return context;
      }
      focus() {
        fakeDocument.activeElement = this;
        this.dispatchEvent(new Event("focus"));
      }
      select() {}
      setSelectionRange(start: number, end: number) {
        this.selectionStart = start;
        this.selectionEnd = end;
      }
      setPointerCapture(pointerId: number) {
        this.captures.add(pointerId);
      }
      hasPointerCapture(pointerId: number) {
        return this.captures.has(pointerId);
      }
      releasePointerCapture(pointerId: number) {
        this.captures.delete(pointerId);
      }
      getBoundingClientRect() {
        return { left: 0, top: 0, right: 168, bottom: 104, width: 168, height: 104 };
      }
    }

    const canvas = new TerminalTestElement();
    const mount = new TerminalTestElement();
    const context = {
      canvas,
      beginPath() {},
      clip() {},
      getTransform: () => ({ a: 1, d: 1 }),
      rect() {},
      resetTransform() {},
      restore() {},
      save() {},
      setTransform() {},
      fillRect: (...args: number[]) => paint("fillRect", args),
      strokeRect: (...args: number[]) => paint("strokeRect", args),
      fillText: (...args: [string, number, number, number?]) => paint("fillText", args),
      measureText: (text: string) => ({
        width: text.length * 8,
        actualBoundingBoxAscent: 9,
        actualBoundingBoxDescent: 3,
      }),
    };
    const fakeDocument = {
      activeElement: null as TerminalTestElement | null,
      createElement: (tag: string) => {
        const element = tag === "canvas" ? canvas : new TerminalTestElement();
        if (tag === "button") buttons.push(element);
        return element;
      },
      fonts: Object.assign(new EventTarget(), { load: async () => [], add() {} }),
    };
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        devicePixelRatio: 1,
        innerHeight: 104,
        requestAnimationFrame: requestFrame,
        cancelAnimationFrame: (id: number) => frames.delete(id),
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        matchMedia: (query: string) =>
          Object.assign(new EventTarget(), { matches: touch && query === "(any-pointer: coarse)" }),
      }),
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: (entries: { target: Element }[]) => void) {
          resizeTargets.set(callback, new Set());
        }
        observe(target: Element) {
          resizeTargets.get(this.callback)?.add(target);
        }
        unobserve(target: Element) {
          resizeTargets.get(this.callback)?.delete(target);
        }
        disconnect() {
          resizeTargets.delete(this.callback);
        }
      },
    );
    const snapshot = vi.spyOn(GhosttyTerminalCore.prototype, "snapshot");
    const onData = vi.fn<(data: string) => void>();

    return {
      canvas,
      mount,
      frames,
      paint,
      requestFrame,
      snapshot,
      onData,
      get pasteButton() {
        const button = buttons.find(
          (button) => button.attributes.get("aria-label") === "Paste into terminal",
        );
        if (!button) throw new Error("No terminal paste button");
        return button;
      },
      button(label: string) {
        const button = buttons.find((button) => button.attributes.get("aria-label") === label);
        if (!button) throw new Error(`No terminal button: ${label}`);
        return button;
      },
      get renderedSnapshot() {
        const result = snapshot.mock.results.at(-1);
        if (result?.type !== "return") throw new Error("No terminal snapshot was rendered");
        return result.value;
      },
      flushFrame() {
        const queued = [...frames.values()];
        frames.clear();
        for (const callback of queued) callback(0);
      },
      resize() {
        for (const [callback, targets] of resizeTargets) {
          callback([...targets].map((target) => ({ target })));
        }
      },
      pointer(
        type: string,
        clientX: number,
        buttons: number,
        modifiers: boolean | Partial<Pick<MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">> = {},
        button = 0,
        clientY = 5,
      ) {
        canvas.dispatchEvent(
          Object.assign(new Event(type, { cancelable: true }), {
            clientX,
            clientY,
            pointerId: 1,
            button,
            buttons,
            ...(typeof modifiers === "boolean" ? { shiftKey: modifiers } : modifiers),
          }),
        );
      },
      touch(type: string, clientY: number, pointerId = 2, clientX = 40, target = canvas) {
        target.dispatchEvent(
          Object.assign(new Event(type, { cancelable: true }), {
            clientX,
            clientY,
            pointerId,
            pointerType: "touch",
            isPrimary: pointerId === 2,
            button: 0,
            buttons: type === "pointerup" ? 0 : 1,
            shiftKey: false,
          }),
        );
      },
      async create(options: Partial<GhosttyTerminalSurfaceOptions> = {}) {
        const surface = await GhosttyTerminalSurface.create(mount as unknown as HTMLElement, {
          theme: {
            foreground: { r: 255, g: 255, b: 255 },
            background: { r: 0, g: 0, b: 0 },
            cursor: { r: 255, g: 255, b: 255 },
          },
          onData,
          onBinary() {},
          onReply: onData,
          onResize() {},
          onSelectionChange() {},
          beforeKey: () => false,
          onLinkActivate() {},
          ...options,
          get visible() {
            return options.visible ?? true;
          },
        });
        surfaces.add(surface);
        return surface;
      },
    };
  }

  afterEach(() => {
    for (const surface of surfaces) surface.dispose();
    surfaces.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("preserves shell Ctrl+A and ordinary application navigation", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    key(surface, "a", "KeyA", { ctrlKey: true });
    key(surface, "PageUp", "PageUp");
    key(surface, "PageDown", "PageDown");
    key(surface, "Home", "Home");
    key(surface, "End", "End");
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual([
      "\x01",
      "\x1b[5~",
      "\x1b[6~",
      "\x1b[H",
      "\x1b[F",
    ]);
    expect(surface.hasSelection()).toBe(false);
  });

  it.each([
    { platform: "iPhone", code: "Backspace", keydowns: "initial", kitty: false },
    { platform: "Linux armv8l", code: "", keydowns: "each", kitty: false },
    { platform: "iPhone", code: "Backspace", keydowns: "none", kitty: false },
    { platform: "iPhone", code: "Backspace", keydowns: "initial", kitty: true },
    { platform: "iPhone", code: "Backspace", keydowns: "none", kitty: false, copy: true },
    { platform: "iPhone", code: "Backspace", keydowns: "none", kitty: true },
    { platform: "Linux armv8l", code: "", keydowns: "none", kitty: true },
    { platform: "Linux armv8l", code: "Unidentified", keydowns: "none", kitty: true },
    {
      platform: "Linux armv8l",
      code: "Backspace",
      keydowns: "initial",
      kitty: true,
      locks: ["CapsLock", "NumLock"],
    },
    {
      platform: "Linux armv8l",
      code: "Backspace",
      keydowns: "each",
      kitty: true,
      locks: ["CapsLock", "NumLock"],
    },
  ])(
    "keeps native Backspace repeat active for $platform with $keydowns keydowns, Kitty $kitty, copy $copy, and locks $locks",
    async ({ platform, code, keydowns, kitty, copy = false, locks = [] }) => {
      vi.stubGlobal("navigator", { platform });
      const harness = createHarness({ touch: true });
      const surface = await harness.create({ beforeKey: () => true });
      if (kitty) surface.write("\x1b[>31u");
      surface.input.focus();
      if (copy) {
        surface.write("copied");
        surface.selectAll();
      }
      const setData = vi.fn();
      surface.input.dispatchEvent(
        Object.assign(new Event("copy", { cancelable: true }), { clipboardData: { setData } }),
      );
      if (copy) expect(setData).toHaveBeenCalledWith("text/plain", "copied");
      else expect(setData).not.toHaveBeenCalled();
      const getModifierState = (modifier: string) => locks.includes(modifier);

      for (let index = 0; index < 3; index += 1) {
        if (keydowns === "each" || (keydowns === "initial" && index === 0)) {
          const press = key(surface, "Backspace", code, { repeat: index > 0, getModifierState });
          expect(press.defaultPrevented).toBe(false);
        }
        surface.input.value = "";
        surface.input.dispatchEvent(
          Object.assign(new Event("input"), {
            inputType: "deleteContentBackward",
            data: null,
            isComposing: false,
          }),
        );
        expect(surface.input.value.length).toBe(1);
        expect(surface.input.selectionStart).toBe(1);
        expect(surface.input.selectionEnd).toBe(1);
      }
      key(surface, "Backspace", code, { getModifierState }, "keyup");
      surface.input.value += "a";
      surface.input.dispatchEvent(new Event("input"));

      const modifiers =
        1 + (locks.includes("CapsLock") ? 64 : 0) + (locks.includes("NumLock") ? 128 : 0);
      const press = `\x1b[127${modifiers > 1 ? `;${modifiers}` : ""}u`;
      const repeat = keydowns === "none" ? press : `\x1b[127;${modifiers}:2u`;
      expect(harness.onData.mock.calls.map(([data]) => data)).toEqual(
        kitty
          ? [press, repeat, repeat, `\x1b[127;${modifiers}:3u`, "a"]
          : ["\x7f", "\x7f", "\x7f", "a"],
      );
    },
  );

  it("copies on Ctrl+Shift+C when a non-Latin layout reports another letter on KeyC", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    Object.assign(surface.input, { select() {} });
    const execCommand = vi.fn(() => true);
    Object.assign(document, { execCommand });
    surface.write("SELECTED_OUTPUT");
    surface.selectAll();
    // Russian layout: Cyrillic Es (U+0421) on the physical C key.
    key(surface, "С", "KeyC", { ctrlKey: true, shiftKey: true });
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(harness.onData).not.toHaveBeenCalled();
  });

  it("sends nothing for Ctrl+Shift+C or Ctrl+Insert without a selection but keeps Ctrl+C", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    key(surface, "C", "KeyC", { ctrlKey: true, shiftKey: true });
    key(surface, "Insert", "Insert", { ctrlKey: true });
    expect(harness.onData).not.toHaveBeenCalled();
    key(surface, "c", "KeyC", { ctrlKey: true });
    key(surface, "Insert", "Insert", { ctrlKey: true, altKey: true });
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual(["\x03", "\x1b[2;7~"]);
  });

  it("sends nothing for Cmd+C on macOS without a selection", async () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    key(surface, "c", "KeyC", { metaKey: true });
    expect(harness.onData).not.toHaveBeenCalled();
  });

  it("skips middle-click selection paste when the desktop turned primary paste off", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("echo hi");
    surface.selectAll();
    const pasteFromClipboard = vi.spyOn(surface, "pasteFromClipboard");

    let primaryPasteEnabled = false;
    Object.assign(window, { desktopBridge: { getPrimaryPasteEnabled: () => primaryPasteEnabled } });
    harness.pointer("pointerdown", 5, 4, {}, 1);
    expect(pasteFromClipboard).not.toHaveBeenCalled();

    primaryPasteEnabled = true;
    harness.pointer("pointerdown", 5, 4, {}, 1);
    expect(pasteFromClipboard).toHaveBeenCalledOnce();
  });

  it("leaves modified history keys with alternate-screen applications", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    surface.write("\x1b[?1049happ");
    key(surface, "PageUp", "PageUp", { shiftKey: true });
    key(surface, "End", "End", { ctrlKey: true, shiftKey: true });
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual(["\x1b[5;2~", "\x1b[1;6F"]);
    surface.selectAll();
    expect(surface.getSelection()).toBe("app");
    surface.write("\x1b[?1049l");
    expect(surface.getSelection()).toBe("");
  });

  it("suppresses local shortcut releases in Kitty sessions, including read-only observers", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    surface.input.readOnly = true;
    surface.write("history\x1b[>31u");
    for (const [name, code, modifiers] of [
      ["PageUp", "PageUp", { shiftKey: true }],
      ["Home", "Home", { ctrlKey: true, shiftKey: true }],
      ["a", "KeyA", { ctrlKey: true, shiftKey: true }],
    ] as const) {
      key(surface, name, code, modifiers);
      key(surface, name, code, modifiers, "keyup");
    }
    expect(surface.getSelection()).toBe("history");
    expect(harness.onData).not.toHaveBeenCalled();

    key(surface, "PageUp", "PageUp");
    key(surface, "PageUp", "PageUp", {}, "keyup");
    expect(harness.onData).toHaveBeenCalledTimes(2);
    expect(harness.onData.mock.calls[1]?.[0]).toContain(":3");
  });

  it("reports Kitty releases only for presses encoded by this surface", async () => {
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    surface.write("\x1b[>11u");

    key(surface, "a", "KeyA");
    key(surface, "a", "KeyA", {}, "keyup");
    key(surface, "Control", "ControlLeft", { ctrlKey: true });
    // App capture stops Ctrl+D before it reaches the terminal input.
    key(surface, "d", "KeyD", { ctrlKey: true }, "keydown", window);
    key(surface, "d", "KeyD", { ctrlKey: true }, "keyup");
    key(surface, "Control", "ControlLeft", {}, "keyup");

    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual([
      "\x1b[97u",
      "\x1b[97;1:3u",
      "\x1b[57442;5u",
      "\x1b[57442;1:3u",
    ]);
  });

  it("keeps a held Kitty press through focus changes and an app-consumed repeat", async () => {
    const harness = createHarness();
    let consumeRepeat = false;
    const surface = await harness.create({ beforeKey: () => !consumeRepeat });
    surface.write("\x1b[>11u");

    key(surface, "a", "KeyA");
    key(surface, "a", "KeyA", { repeat: true });
    surface.input.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    surface.input.dispatchEvent(new Event("focus"));
    consumeRepeat = true;
    key(surface, "a", "KeyA", { repeat: true });
    key(surface, "a", "KeyA", {}, "keyup");

    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual([
      "\x1b[97u",
      "\x1b[97;1:2u",
      "\x1b[97;1:3u",
    ]);
  });

  it("reports focus transitions only while DEC 1004 is enabled", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create();
    const blur = () => surface.input.dispatchEvent(new Event("blur"));
    const reports = () => harness.onData.mock.calls.map(([data]) => data);

    surface.write("\x1b[?1004h");
    surface.focus();
    surface.focus();
    blur();
    blur();
    expect(reports()).toEqual(["\x1b[I", "\x1b[O"]);

    harness.onData.mockClear();
    surface.write("\x1b[?1004l");
    surface.focus();
    blur();
    expect(reports()).toEqual([]);
  });

  it("reports the blur of an input focused while the surface was still loading", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const pending = harness.create();
    harness.mount.children[1]?.focus();
    const surface = await pending;

    surface.write("\x1b[?1004h");
    surface.input.dispatchEvent(new Event("blur"));
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual(["\x1b[O"]);
  });

  it.each([false, true])(
    "honors host interception, IME candidates, and AltGr with touch %s",
    async (touch) => {
      vi.stubGlobal("navigator", { platform: "Linux x86_64" });
      const harness = createHarness({ touch });
      let allow = false;
      const surface = await harness.create({ beforeKey: () => allow });
      surface.write("hello\x1b[>31u");
      key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true });
      key(surface, "a", "KeyA", {}, "keyup");
      expect(surface.hasSelection()).toBe(false);
      allow = true;
      surface.input.value = "候補";
      key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true, isComposing: true });
      key(surface, "a", "KeyA", {}, "keyup");
      key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true, keyCode: 229 });
      key(surface, "a", "KeyA", {}, "keyup");
      key(surface, "a", "KeyA", {
        ctrlKey: true,
        shiftKey: true,
        altKey: true,
        getModifierState: (modifier) => modifier === "AltGraph",
      });
      key(surface, "a", "KeyA", {}, "keyup");
      surface.input.dispatchEvent(
        Object.assign(new Event("input"), {
          inputType: "deleteContentBackward",
          data: null,
          isComposing: true,
        }),
      );
      expect(surface.input.value).toBe("候補");
      expect(surface.hasSelection()).toBe(false);
      expect(harness.onData).not.toHaveBeenCalled();
    },
  );

  function paste(surface: GhosttyTerminalSurface, text: string) {
    surface.input.dispatchEvent(
      Object.assign(new Event("paste", { cancelable: true }), {
        clipboardData: { getData: () => text },
      }),
    );
  }

  function hold(harness: ReturnType<typeof createHarness>, clientY = 5, clientX = 40) {
    harness.touch("pointerdown", clientY, 2, clientX);
    vi.advanceTimersByTime(500);
    harness.touch("pointerup", clientY, 2, clientX);
    harness.flushFrame();
  }

  it("opens a hold menu and selects a word without sending a tap to the terminal", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("alpha beta gamma\x1b[?1000h");
    const focus = vi.spyOn(surface.input, "focus");
    const menu = harness.pasteButton.parentElement;
    expect(menu?.hidden).toBe(true);

    hold(harness, 5, 60);

    expect(surface.getSelection()).toBe("beta");
    expect(menu?.hidden).toBe(false);
    expect(harness.button("Copy terminal selection").hidden).toBe(false);
    expect(harness.button("Selection start").hidden).toBe(false);
    expect(harness.button("Selection end").hidden).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    expect(harness.onData).not.toHaveBeenCalled();

    surface.clearSelection();
    hold(harness, 60);
    expect(surface.hasSelection()).toBe(false);
    expect(menu?.hidden).toBe(false);
    expect(harness.button("Copy terminal selection").hidden).toBe(true);

    key(surface, "Escape", "Escape", {}, "keydown", window);
    expect(menu?.hidden).toBe(true);
    hold(harness, 5, 60);
    expect(surface.hasSelection()).toBe(true);
    window.dispatchEvent(new Event("pointerdown"));
    expect(surface.hasSelection()).toBe(false);
    expect(menu?.hidden).toBe(true);
  });

  it("keeps tapping for input and swiping for scrollback", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write(`${"history\r\n".repeat(30)}prompt`);
    const focus = vi.spyOn(surface.input, "focus");
    harness.touch("pointerdown", 60);
    harness.touch("pointerup", 60);
    expect(focus).toHaveBeenCalledOnce();

    harness.touch("pointerdown", 60);
    harness.touch("pointermove", 90);
    harness.touch("pointerup", 90);
    vi.advanceTimersByTime(500);
    expect(surface.isAtBottom()).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
    expect(surface.hasSelection()).toBe(false);
    expect(harness.pasteButton.parentElement?.hidden).toBe(true);
    expect(harness.onData).not.toHaveBeenCalled();
  });

  it("adjusts both touch selection endpoints and copies from a read-only terminal", async () => {
    const harness = createHarness();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const surface = await harness.create();
    surface.input.readOnly = true;
    surface.write("alpha beta gamma");
    hold(harness, 5, 60);
    const end = harness.button("Selection end");
    let y = Number.parseFloat(end.style.top!) + 10;
    let x = Number.parseFloat(end.style.left!);
    harness.touch("pointerdown", y, 2, x, end);
    harness.touch("pointermove", y, 2, 132, end);
    harness.touch("pointerup", y, 2, 132, end);
    harness.flushFrame();
    expect(surface.getSelection()).toBe("beta gamma");

    const start = harness.button("Selection start");
    y = Number.parseFloat(start.style.top!) + 10;
    x = Number.parseFloat(start.style.left!);
    harness.touch("pointerdown", y, 2, x, start);
    harness.touch("pointermove", y, 2, 4, start);
    harness.touch("pointerup", y, 2, 4, start);
    harness.flushFrame();
    expect(surface.getSelection()).toBe("alpha beta gamma");
    expect(harness.pasteButton.hidden).toBe(true);

    const clear = surface.clearSelection.bind(surface);
    const copied = new Promise<void>((resolve) => {
      vi.spyOn(surface, "clearSelection").mockImplementation(() => {
        clear();
        resolve();
      });
    });
    harness.button("Copy terminal selection").dispatchEvent(new Event("click"));
    expect(writeText).toHaveBeenCalledWith("alpha beta gamma");
    await copied;
    expect(surface.hasSelection()).toBe(false);
    expect(harness.onData).not.toHaveBeenCalled();
  });

  it("routes an overlapping handle hit to the nearest selection endpoint", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("alpha x gamma");
    hold(harness, 5, 55);
    expect(surface.getSelection()).toBe("x");
    const start = harness.button("Selection start");
    const end = harness.button("Selection end");
    const x = Number.parseFloat(start.style.left!);
    const y = Number.parseFloat(start.style.top!);
    harness.touch("pointerdown", y, 2, x, end);
    harness.touch("pointermove", y, 2, 4, start);
    harness.touch("pointerup", y, 2, 4, start);
    expect(surface.getSelection()).toBe("alpha x");
    expect(harness.onData).not.toHaveBeenCalled();
  });

  it.each(["swipe", "pointercancel", "multitouch", "hidden", "disposed", "reset"])(
    "cancels a pending hold on %s",
    async (cancel) => {
      const harness = createHarness();
      const surface = await harness.create();
      surface.write("alpha beta gamma");
      harness.touch("pointerdown", 60);
      if (cancel === "swipe") harness.touch("pointermove", 20);
      else if (cancel === "pointercancel") harness.touch("pointercancel", 60);
      else if (cancel === "multitouch") harness.touch("pointerdown", 60, 3);
      else if (cancel === "hidden") surface.setVisible(false);
      else if (cancel === "disposed") surface.dispose();
      else surface.resetAndWrite("replacement");
      vi.advanceTimersByTime(500);
      expect(harness.pasteButton.parentElement?.hidden).toBe(true);
      if (cancel !== "disposed") expect(surface.hasSelection()).toBe(false);
      expect(harness.onData).not.toHaveBeenCalled();
      if (cancel === "hidden") {
        surface.setVisible(true);
        hold(harness, 5, 60);
        expect(surface.getSelection()).toBe("beta");
      }
    },
  );

  it("reads the clipboard in the touch gesture and encodes each paste once", async () => {
    const harness = createHarness();
    const readText = vi.fn().mockResolvedValue("echo hi\nnext line");
    vi.stubGlobal("navigator", { clipboard: { readText } });
    const surface = await harness.create();
    surface.write("\x1b[?2004h");

    for (let attempt = 0; attempt < 2; attempt += 1) {
      hold(harness);
      const focused = new Promise<void>((resolve) => {
        surface.input.addEventListener("focus", () => resolve(), { once: true });
      });
      harness.pasteButton.dispatchEvent(new Event("click"));
      expect(readText).toHaveBeenCalledTimes(attempt + 1);
      await focused;
    }

    expect(harness.onData.mock.calls).toEqual([
      ["\x1b[200~echo hi\nnext line\x1b[201~"],
      ["\x1b[200~echo hi\nnext line\x1b[201~"],
    ]);
  });

  it.each(["read-only", "hidden", "disposed", "dismissed", "reset"])(
    "drops touch paste when the terminal becomes %s during the clipboard read",
    async (state) => {
      const harness = createHarness();
      let resolveRead!: (text: string) => void;
      const read = new Promise<string>((resolve) => {
        resolveRead = resolve;
      });
      const readText = vi.fn(() => read);
      vi.stubGlobal("navigator", { clipboard: { readText } });
      const surface = await harness.create();
      hold(harness);
      harness.pasteButton.dispatchEvent(new Event("click"));
      expect(readText).toHaveBeenCalledOnce();

      if (state === "read-only") surface.input.readOnly = true;
      else if (state === "hidden") surface.setVisible(false);
      else if (state === "disposed") surface.dispose();
      else if (state === "dismissed") surface.clearSelection();
      else surface.resetAndWrite("replacement");
      resolveRead("echo hi");
      await read;
      await vi.advanceTimersByTimeAsync(0);

      harness.pasteButton.dispatchEvent(new Event("click"));
      expect(readText).toHaveBeenCalledOnce();
      expect(harness.onData).not.toHaveBeenCalled();
    },
  );

  it.each(["unavailable", "denied"])(
    "reports %s clipboard access without sending input",
    async (failure) => {
      const harness = createHarness();
      vi.stubGlobal("navigator", {
        clipboard:
          failure === "unavailable"
            ? undefined
            : {
                readText: () => Promise.reject(new Error("Permission denied")),
              },
      });
      const surface = await harness.create();
      hold(harness);
      const focused = new Promise<void>((resolve) => {
        surface.input.addEventListener("focus", () => resolve(), { once: true });
      });
      harness.pasteButton.dispatchEvent(new Event("click"));
      await focused;

      const error = harness.pasteButton.parentElement?.children.find(
        (child) => child.attributes.get("role") === "alert",
      );
      expect(error?.hidden).toBe(false);
      expect(error?.textContent).toMatch(/clipboard/i);
      expect(harness.onData).not.toHaveBeenCalled();

      vi.stubGlobal("navigator", { clipboard: { readText: async () => "echo hi" } });
      const recovered = new Promise<void>((resolve) => {
        surface.input.addEventListener("focus", () => resolve(), { once: true });
      });
      harness.pasteButton.dispatchEvent(new Event("click"));
      await recovered;
      expect(error?.hidden).toBe(true);
      expect(harness.onData.mock.calls).toEqual([["echo hi"]]);
    },
  );

  it.each(
    [
      "key press",
      "text input",
      "text before sentinel",
      "IME commit",
      "native paste",
      "clipboard shortcut",
      "clipboard action",
      "touch paste",
    ].flatMap((input) => [
      { input, touch: false },
      { input, touch: true },
    ]),
  )(
    "returns to the bottom on $input while viewing history with touch $touch",
    async ({ input, touch }) => {
      const harness = createHarness({ touch });
      const read = Promise.resolve("a");
      vi.stubGlobal("navigator", {
        platform: "Linux x86_64",
        clipboard: { readText: () => read },
      });
      const surface = await harness.create({ beforeKey: () => true });
      surface.input.focus();
      surface.write(`${"history\r\n".repeat(30)}prompt`);
      key(surface, "Home", "Home", { ctrlKey: true, shiftKey: true });
      harness.flushFrame();
      expect(surface.isAtBottom()).toBe(false);

      switch (input) {
        case "key press":
          key(surface, "a", "KeyA");
          break;
        case "text input":
          surface.input.value += "a";
          surface.input.dispatchEvent(new Event("input"));
          break;
        case "text before sentinel":
          surface.input.value = `a${surface.input.value}`;
          surface.input.dispatchEvent(new Event("input"));
          break;
        case "IME commit":
          surface.input.dispatchEvent(new Event("compositionstart"));
          surface.input.value += "a";
          surface.input.dispatchEvent(Object.assign(new Event("compositionend"), { data: "a" }));
          break;
        case "native paste":
          paste(surface, "a");
          break;
        case "clipboard shortcut":
          key(surface, "v", "KeyV", { ctrlKey: true, shiftKey: true });
          await read;
          break;
        case "clipboard action":
          await surface.pasteFromClipboard(() => read);
          break;
        case "touch paste":
          hold(harness);
          await new Promise<void>((resolve) => {
            surface.input.addEventListener("focus", () => resolve(), { once: true });
            harness.pasteButton.dispatchEvent(new Event("click"));
          });
          break;
      }

      expect(harness.onData.mock.calls).toEqual([["a"]]);
      expect(surface.isAtBottom()).toBe(true);
      harness.flushFrame();
      expect(harness.renderedSnapshot.rowData.some((row) => row.text.includes("prompt"))).toBe(
        true,
      );
    },
  );

  it.each([
    ["Control", "ControlLeft", { ctrlKey: true }],
    ["Shift", "ShiftLeft", { shiftKey: true }],
    ["Alt", "AltLeft", { altKey: true }],
    ["Meta", "MetaLeft", { metaKey: true }],
    ["AltGraph", "AltRight", { ctrlKey: true, altKey: true }],
    ["CapsLock", "CapsLock", { getModifierState: (key: string) => key === "CapsLock" }],
    ["NumLock", "NumLock", { getModifierState: (key: string) => key === "NumLock" }],
  ] as const)("keeps history visible for Kitty %s reports", async (name, code, modifiers) => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    surface.write(`${"history\r\n".repeat(30)}prompt\x1b[>11u`);
    key(surface, "Home", "Home", { ctrlKey: true, shiftKey: true });
    expect(surface.isAtBottom()).toBe(false);

    key(surface, name, code, modifiers);
    expect(harness.onData).toHaveBeenCalledTimes(1);
    expect(harness.onData.mock.calls[0]?.[0]).not.toBe("");
    expect(surface.isAtBottom()).toBe(false);

    key(surface, name, code, {}, "keyup");
    expect(harness.onData).toHaveBeenCalledTimes(2);
    expect(harness.onData.mock.calls[1]?.[0]).toContain(":3u");
    expect(surface.isAtBottom()).toBe(false);

    key(surface, "a", "KeyA");
    expect(harness.onData.mock.calls[2]).toEqual(["\x1b[97u"]);
    expect(surface.isAtBottom()).toBe(true);
  });

  it("keeps history visible during copying, local navigation, and terminal replies", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    let allow = true;
    const surface = await harness.create({ beforeKey: () => allow });
    surface.write(`${"history\r\n".repeat(30)}prompt`);
    key(surface, "PageUp", "PageUp", { shiftKey: true });
    expect(surface.isAtBottom()).toBe(false);

    key(surface, "Shift", "ShiftLeft", { shiftKey: true });
    key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true });
    const selection = surface.getSelection();
    expect(selection).toContain("history");
    key(surface, "c", "KeyC", { ctrlKey: true });
    const setData = vi.fn();
    surface.input.dispatchEvent(
      Object.assign(new Event("copy", { cancelable: true }), { clipboardData: { setData } }),
    );
    expect(setData).toHaveBeenCalledWith("text/plain", selection);
    allow = false;
    key(surface, "a", "KeyA");
    expect(harness.onData).not.toHaveBeenCalled();
    expect(surface.isAtBottom()).toBe(false);

    surface.write("\r\noutput\x1b[5n");
    expect(harness.onData.mock.calls).toEqual([["\x1b[0n"]]);
    expect(surface.isAtBottom()).toBe(false);
  });

  it.each(["native", "clipboard"])("pastes once when %s arrives first", async (first) => {
    const harness = createHarness();
    const read = Promise.resolve("echo hi");
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      clipboard: { readText: () => read },
    });
    const surface = await harness.create({ beforeKey: () => true });

    key(surface, "v", "KeyV", { metaKey: true });
    if (first === "native") paste(surface, "echo hi");
    await read;
    if (first === "clipboard") paste(surface, "echo hi");

    expect(harness.onData.mock.calls).toEqual([["echo hi"]]);
  });

  it.each(["V keyup", "blur", "Meta keyup without V keyup"])(
    "accepts a later identical menu paste after %s",
    async (end) => {
      const harness = createHarness();
      const read = Promise.resolve("echo hi");
      vi.stubGlobal("navigator", {
        platform: "MacIntel",
        clipboard: { readText: () => read },
      });
      const surface = await harness.create({ beforeKey: () => true });

      key(surface, "v", "KeyV", { metaKey: true });
      await read;
      expect(harness.onData.mock.calls).toEqual([["echo hi"]]);
      if (end === "blur") surface.input.dispatchEvent(new Event("blur"));
      else if (end === "V keyup") key(surface, "v", "KeyV", { metaKey: true }, "keyup");
      // macOS can omit V keyup while Command is held.
      else key(surface, "Meta", "MetaLeft", {}, "keyup");
      paste(surface, "echo hi");

      expect(harness.onData.mock.calls).toEqual([["echo hi"], ["echo hi"]]);
    },
  );

  it("keeps a selection through redraws until the selected text changes", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    const seed = nextTerminalAttachSeedState();
    let state = applyTerminalAttachStreamEvent(seed, {
      type: "snapshot",
      snapshot: {
        threadId: "thread",
        terminalId: "term-1",
        cwd: "/repo",
        worktreePath: null,
        status: "running",
        pid: 123,
        history: "* Working |",
        exitCode: null,
        exitSignal: null,
        label: "Terminal",
        updatedAt: "2026-10-20T00:00:00.000Z",
      },
    });
    let cursor = synchronizeTerminalSession(surface, seed, state, INITIAL_TERMINAL_OUTPUT_CURSOR);
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointermove", 85, 1);
    harness.pointer("pointerup", 85, 0);
    expect(surface.getSelection()).toBe("* Working |");

    // A TUI repaints its spinner line in place, the way Claude Code redraws.
    const redraw = (data: string) => {
      const previous = state;
      state = applyTerminalAttachStreamEvent(state, {
        type: "output",
        threadId: "thread",
        terminalId: "term-1",
        data,
      });
      cursor = synchronizeTerminalSession(surface, previous, state, cursor);
    };
    redraw("\r\x1b[2K* Working |");
    expect(surface.getSelection()).toBe("* Working |");

    redraw("\r\x1b[2K* Working /");
    expect(surface.getSelection()).toBe("");
    expect(surface.getSelectionPosition()).toBeNull();
  });

  it("keeps a multiline selection when Control-click opens the context menu on macOS", async () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const harness = createHarness();
    let selectionAtContextMenu: string | null = null;
    const surface = await harness.create({
      onContextMenu: () => {
        selectionAtContextMenu = surface.getSelection();
      },
    });
    surface.write("alpha\r\nbravo\r\ncharlie");
    harness.flushFrame();
    harness.pointer("pointerdown", 1, 1, {}, 0, 1);
    harness.pointer("pointermove", 55, 1, {}, 0, 30);
    harness.pointer("pointerup", 55, 0, {}, 0, 30);
    const selected = surface.getSelection();
    expect(selected.split("\n").length).toBeGreaterThan(1);

    // macOS Chromium reports Control-click as a primary press, then fires contextmenu on press.
    harness.pointer("pointerdown", 9, 1, { ctrlKey: true }, 0, 1);
    harness.canvas.dispatchEvent(
      Object.assign(new Event("contextmenu", { cancelable: true }), {
        clientX: 9,
        clientY: 1,
        button: 0,
        buttons: 1,
        ctrlKey: true,
      }),
    );

    expect(selectionAtContextMenu).toBe(selected);
  });

  it("reports where a selection sits after output scrolls it", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    const rows = Array.from({ length: 10 }, (_, index) => `row ${index}`);
    surface.write(`\x1b[?1049h\x1b[H${rows.join("\r\n")}`);
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1, {}, 0, 50);
    harness.pointer("pointermove", 45, 1, {}, 0, 50);
    harness.pointer("pointerup", 45, 0, {}, 0, 50);
    const text = surface.getSelection();
    const before = surface.getSelectionPosition();
    expect(text).toMatch(/^row \d$/);

    surface.write("\r\nrow 10\r\nrow 11");
    expect(surface.getSelection()).toBe(text);
    expect(surface.getSelectionPosition()?.start.y).toBe(before!.start.y - 2);
  });

  it("keeps a drag anchored to its text when output scrolls it mid-drag", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    const rows = Array.from({ length: 10 }, (_, index) => `row ${index}`);
    surface.write(`\x1b[?1049h\x1b[H${rows.join("\r\n")}`);
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1, {}, 0, 50);
    harness.pointer("pointermove", 45, 1, {}, 0, 50);
    expect(surface.getSelection()).toBe("row 6");

    // The pointer stays over the row that output scrolls "row 8" into.
    surface.write("\r\nrow 10\r\nrow 11");
    harness.pointer("pointermove", 53, 1, {}, 0, 50);
    expect(surface.getSelection()).toBe("row 6\nrow 7\nrow 8");
  });

  describe.each(["MacIntel", "Win32", "Linux x86_64"])("terminal links on %s", (platform) => {
    it.each([
      { kind: "URL", output: "https://t3.codes", target: "https://t3.codes" },
      { kind: "path", output: "/repo/file.ts", target: "/repo/file.ts" },
      {
        kind: "explicit hyperlink",
        output: "\x1b]8;;https://t3.codes\x1b\\T3 Code\x1b]8;;\x1b\\",
        target: "https://t3.codes",
      },
    ])("requires the platform modifier to open a $kind", async ({ output, target }) => {
      vi.stubGlobal("navigator", { platform });
      const harness = createHarness();
      const onLinkActivate = vi.fn();
      const surface = await harness.create({ onLinkActivate });
      const mac = platform === "MacIntel";
      const modifier = mac ? { metaKey: true } : { ctrlKey: true };
      const wrongModifier = mac ? { ctrlKey: true } : { metaKey: true };
      surface.write(output);
      harness.flushFrame();

      // Separate click positions keep multi-click selection from suppressing activation.
      for (const [x, modifiers] of [
        [5, {}],
        [13, wrongModifier],
        [21, { ctrlKey: true, metaKey: true }],
      ] as const) {
        harness.pointer("pointerdown", x, 1, modifiers);
        harness.pointer("pointerup", x, 0, modifiers);
      }
      harness.touch("pointerdown", 5);
      harness.touch("pointerup", 5);
      expect(onLinkActivate).not.toHaveBeenCalled();

      harness.pointer("pointermove", 5, 0);
      expect(surface.canvas.title).toBe(`${target}\n${mac ? "Cmd" : "Ctrl"}+click to open`);
      harness.pointer("pointerleave", 5, 0);
      expect(surface.canvas.title).toBe("");

      harness.pointer("pointerdown", 5, 1);
      harness.pointer("pointermove", 45, 1);
      harness.pointer("pointerup", 45, 0);
      expect(surface.getSelection()).not.toBe("");
      expect(onLinkActivate).not.toHaveBeenCalled();

      harness.pointer("pointerdown", 13, 1, modifier);
      harness.pointer("pointerup", 13, 0);
      harness.pointer("pointerdown", 21, 1, modifier);
      harness.pointer("pointercancel", 21, 0, modifier);
      expect(onLinkActivate).not.toHaveBeenCalled();

      harness.pointer("pointerdown", 29, 1, modifier);
      harness.pointer("pointerup", 29, 0, modifier);
      expect(onLinkActivate).toHaveBeenCalledExactlyOnceWith(target, expect.any(Event));
    });
  });

  it("does not activate a link replaced before pointer release", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const onLinkActivate = vi.fn();
    const surface = await harness.create({ onLinkActivate });
    surface.write("https://first.example");
    harness.flushFrame();

    harness.pointer("pointerdown", 5, 1, { ctrlKey: true });
    surface.write("\x1b[2J\x1b[Hhttps://second.example");
    harness.flushFrame();
    harness.pointer("pointerup", 5, 0, { ctrlKey: true });

    expect(onLinkActivate).not.toHaveBeenCalled();
  });

  it.each([
    { scenario: "missing", exists: false },
    { scenario: "file", exists: true },
    { scenario: "replaced", exists: true },
    { scenario: "superseded", exists: false },
    { scenario: "hidden", exists: false },
    { scenario: "dragged", exists: true },
    { scenario: "keyboard-selected", exists: false },
    { scenario: "selection-cleared", exists: true },
    { scenario: "output-cleaned", exists: true },
  ])(
    "validates a quick modifier click without waiting for hover: $scenario",
    async ({ scenario, exists }) => {
      vi.stubGlobal("navigator", { platform: "Linux x86_64" });
      const harness = createHarness();
      let resolveValidation!: (exists: boolean) => void;
      const validation = new Promise<boolean>((resolve) => {
        resolveValidation = resolve;
      });
      const validateLink = vi.fn(() => validation);
      const onLinkActivate = vi.fn();
      const surface = await harness.create({
        beforeKey: () => true,
        canActivateLink: () => false,
        validateLink,
        onLinkActivate,
      });
      surface.write("src/main.ts");
      harness.flushFrame();
      surface.selectAll();
      expect(surface.getSelection()).toBe("src/main.ts");
      harness.pointer("pointerdown", 5, 1, { ctrlKey: true });
      expect(validateLink).toHaveBeenCalledWith("src/main.ts");
      if (scenario === "dragged") harness.pointer("pointermove", 45, 1);
      harness.pointer("pointerup", 5, 0, { ctrlKey: true });
      expect(onLinkActivate).not.toHaveBeenCalled();
      if (scenario === "replaced") {
        surface.write("\r\x1b[2Ksrc/other.ts");
        harness.flushFrame();
      }
      if (scenario === "superseded") harness.pointer("pointerdown", 5, 1);
      if (scenario === "hidden") {
        surface.setVisible(false);
        surface.setVisible(true);
      }
      if (scenario === "keyboard-selected")
        key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true });
      if (scenario === "selection-cleared") surface.clearSelection();
      if (scenario === "output-cleaned") surface.clearSelection({ source: "output" });
      resolveValidation(exists);
      await validation;
      expect(onLinkActivate).toHaveBeenCalledTimes(
        scenario === "file" || scenario === "output-cleaned" ? 1 : 0,
      );
      if (scenario === "missing" || scenario === "selection-cleared")
        expect(surface.getSelection()).toBe("");
      if (
        scenario === "file" ||
        scenario === "hidden" ||
        scenario === "superseded" ||
        scenario === "keyboard-selected"
      ) {
        expect(surface.getSelection()).not.toBe("");
      }
    },
  );

  it.each([
    { scenario: "the whole candidate exists", existing: "./a:1:22:DD", opened: "./a:1:22:DD" },
    { scenario: "only its location exists", existing: "./a:1:22", opened: "./a:1:22" },
    { scenario: "neither exists", existing: "", opened: null },
  ])("opens a path with text after its location when $scenario", async ({ existing, opened }) => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const onLinkActivate = vi.fn();
    const onLinkHover = vi.fn();
    const validateLink = vi.fn(async (text: string) => text === existing);
    const surface = await harness.create({
      beforeKey: () => true,
      canActivateLink: () => false,
      validateLink,
      onLinkActivate,
      onLinkHover,
    });
    surface.write("./a:1:22:DD");
    harness.flushFrame();
    vi.advanceTimersByTime(250);
    harness.pointer("pointermove", 5, 0);
    expect(onLinkHover).toHaveBeenLastCalledWith("./a:1:22:DD", "./a:1:22");
    harness.pointer("pointerdown", 5, 1, { ctrlKey: true });
    harness.pointer("pointerup", 5, 0, { ctrlKey: true });
    await vi.waitFor(() =>
      expect(validateLink).toHaveBeenCalledTimes(existing === "./a:1:22:DD" ? 1 : 2),
    );
    await Promise.resolve();
    expect(onLinkActivate.mock.calls.map(([text]) => text)).toEqual(opened ? [opened] : []);
  });

  it("only requests validation for a stable visible link under the pointer", async () => {
    const harness = createHarness();
    const onLinkHover = vi.fn();
    const surface = await harness.create({ onLinkHover, canActivateLink: () => false });
    surface.write("\x1b[?1049h\x1b[Hsrc/first.ts");
    harness.flushFrame();
    vi.advanceTimersByTime(250);
    expect(onLinkHover).not.toHaveBeenCalled();

    harness.pointer("pointermove", 5, 0);
    expect(onLinkHover).toHaveBeenLastCalledWith("src/first.ts");
    onLinkHover.mockClear();
    for (let index = 0; index < 100; index++) {
      surface.write(`\r\x1b[2Ksrc/file-${index}.ts`);
      harness.flushFrame();
      vi.advanceTimersByTime(10);
    }
    vi.advanceTimersByTime(239);
    expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([]);
    vi.advanceTimersByTime(1);
    harness.flushFrame();
    vi.advanceTimersByTime(1_000);
    expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([["src/file-99.ts"]]);
    onLinkHover.mockClear();

    harness.pointer("pointerleave", 5, 0);
    surface.write("\r\x1b[2Ksrc/recent.ts");
    harness.flushFrame();
    vi.advanceTimersByTime(150);
    harness.pointer("pointermove", 5, 0);
    vi.advanceTimersByTime(99);
    expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(onLinkHover).toHaveBeenLastCalledWith("src/recent.ts");
    onLinkHover.mockClear();

    harness.pointer("pointerleave", 5, 0);
    surface.write("\r\x1b[2Ksrc/still.ts");
    harness.flushFrame();
    vi.advanceTimersByTime(250);
    surface.write("\x1b[2;1Hother output");
    harness.flushFrame();
    harness.pointer("pointermove", 5, 0);
    expect(onLinkHover).toHaveBeenLastCalledWith("src/still.ts");
    onLinkHover.mockClear();

    surface.write("\x1b[H\x1b[2Ksrc/move.ts");
    harness.flushFrame();
    harness.pointer("pointermove", 45, 0);
    vi.advanceTimersByTime(150);
    surface.write("\r\x1b[2K src/move.ts");
    harness.flushFrame();
    vi.advanceTimersByTime(249);
    expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(onLinkHover).toHaveBeenLastCalledWith("src/move.ts");
    onLinkHover.mockClear();

    for (const [index, cancel] of [
      () => {
        surface.write("\r\x1b[2Kplain text");
        harness.flushFrame();
      },
      () => harness.pointer("pointerleave", 5, 0),
      () => surface.setVisible(false),
      () => surface.dispose(),
    ].entries()) {
      surface.setVisible(true);
      surface.write(`\x1b[H\x1b[2Ksrc/next-${index}.ts`);
      harness.flushFrame();
      harness.pointer("pointermove", 5, 0);
      cancel();
      vi.advanceTimersByTime(250);
      expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([]);
    }
  });

  it.each([false, true])(
    "uses visibility %s if it changes while WASM initializes",
    async (visible) => {
      const harness = createHarness();
      let markCreated!: () => void;
      const created = new Promise<void>((resolve) => {
        markCreated = resolve;
      });
      let finishLoading!: () => void;
      const release = new Promise<void>((resolve) => {
        finishLoading = resolve;
      });
      const create = GhosttyTerminalCore.create;
      vi.spyOn(GhosttyTerminalCore, "create").mockImplementation(async (...args) => {
        const core = await create(...args);
        markCreated();
        await release;
        return core;
      });
      let currentVisible = !visible;
      const onReply = vi.fn();
      const pending = harness.create({
        onReply,
        get visible() {
          return currentVisible;
        },
      });
      await created;
      currentVisible = visible;
      harness.paint.mockClear();
      finishLoading();
      const surface = await pending;

      expect(harness.snapshot).toHaveBeenCalledTimes(visible ? 1 : 0);
      if (!visible) expect(harness.paint).not.toHaveBeenCalled();
      surface.write("ready\x1b[5n");
      expect(onReply).toHaveBeenCalledWith("\x1b[0n");
      expect(harness.onData).not.toHaveBeenCalled();
      if (!visible) {
        expect(harness.frames.size).toBe(0);
        surface.setVisible(true);
      } else {
        harness.flushFrame();
      }
      expect(harness.renderedSnapshot.rowData[0]?.text).toContain("ready");
    },
  );
});

const cell = (text: string): GhosttyCell => ({
  text,
  wide: 0,
  foreground: { r: 255, g: 255, b: 255 },
  background: { r: 0, g: 0, b: 0 },
  bold: false,
  italic: false,
  invisible: false,
  strikethrough: false,
  overline: false,
  underline: false,
  selected: false,
});

describe("terminalLinkAtPositionWithRange", () => {
  it.each([
    { text: "https://example.com/日本", cols: 80, end: { x: 23, y: 0 } },
    { text: "src/日本/main.ts:3:1", cols: 80, end: { x: 19, y: 0 } },
    { text: "https://example.com/🙂", cols: 80, end: { x: 21, y: 0 } },
    { text: "https://example.com/日本", cols: 23, end: { x: 1, y: 1 } },
  ])("keeps every cell of $text clickable at $cols columns", async ({ text, cols, end }) => {
    const core = await GhosttyTerminalCore.create(
      cols,
      3,
      8,
      16,
      {
        foreground: { r: 255, g: 255, b: 255 },
        background: { r: 0, g: 0, b: 0 },
        cursor: { r: 255, g: 255, b: 255 },
      },
      () => {},
    );
    try {
      core.write(text + " next");
      const rows = core.snapshot().rowData;
      for (let y = 0; y <= end.y; y += 1) {
        const lastColumn = y === end.y ? end.x : cols - 2;
        for (let x = 0; x <= lastColumn; x += 1) {
          expect(terminalLinkAtPositionWithRange(rows, y, x)).toEqual({
            text,
            range: { start: { x: 0, y: 0 }, end },
          });
        }
      }
      expect(terminalLinkAtPositionWithRange(rows, end.y, end.x + 1)).toBeNull();
    } finally {
      core.dispose();
    }
  });

  it("offers the location of a grep hit as the fallback only from the pointer on it", () => {
    const text = "./src/a.js:1:function inner() {";
    const row: GhosttyRow = {
      cells: Array.from(text, (character) => cell(character)),
      text,
      isWrapContinuation: false,
      wrapsToNext: false,
    };
    const whole = {
      text: "./src/a.js:1:function",
      range: { start: { x: 0, y: 0 }, end: { x: 20, y: 0 } },
    };
    expect(terminalLinkAtPositionWithRange([row], 0, 11)).toEqual({
      ...whole,
      fallback: { text: "./src/a.js:1", range: { start: { x: 0, y: 0 }, end: { x: 11, y: 0 } } },
    });
    expect(terminalLinkAtPositionWithRange([row], 0, 12)).toEqual(whole);
  });

  it("activates a wrapped quoted Windows path from its spaces and position suffix", () => {
    const row = (text: string, isWrapContinuation: boolean): GhosttyRow => ({
      cells: Array.from(text, (character) => cell(character)),
      text,
      isWrapContinuation,
      wrapsToNext: false,
    });
    const first = String.raw`"C:\Users\Jane `;
    const second = String.raw`Doe\index.ts":12:7`;
    const rows = [row(first, false), row(second, true)];
    const expected = {
      text: String.raw`C:\Users\Jane Doe\index.ts:12:7`,
      range: { start: { x: 1, y: 0 }, end: { x: second.length - 1, y: 1 } },
    };
    expect(terminalLinkAtPositionWithRange(rows, 0, first.length - 1)).toEqual(expected);
    expect(terminalLinkAtPositionWithRange(rows, 1, second.length - 1)).toEqual(expected);
    expect(terminalLinkAtPositionWithRange(rows, 0, 0)).toBeNull();
  });

  it("maps terminal cells to UTF-16 offsets after a wide emoji", () => {
    const cells = [
      cell("🙂"),
      cell(""),
      ...Array.from("https://t3.codes", (character) => cell(character)),
    ];
    const row: GhosttyRow = {
      cells,
      text: cells
        .map((value) => value.text || " ")
        .join("")
        .trimEnd(),
      isWrapContinuation: false,
      wrapsToNext: false,
    };

    expect(terminalLinkAtPositionWithRange([row], 0, 2)?.text).toBe("https://t3.codes");
    expect(terminalLinkAtPositionWithRange([row], 0, cells.length - 1)?.text).toBe(
      "https://t3.codes",
    );
    expect(terminalLinkAtPositionWithRange([row], 0, 0)).toBeNull();
    expect(terminalLinkAtPositionWithRange([row], 0, 8)?.range).toEqual({
      start: { x: 2, y: 0 },
      end: { x: cells.length - 1, y: 0 },
    });
  });

  it("uses shared path matching and reconstructs soft-wrapped links", () => {
    const row = (text: string, isWrapContinuation: boolean, wrapsToNext = false): GhosttyRow => ({
      cells: Array.from(text.padEnd(16), (character) => cell(character)),
      text: text.trimEnd(),
      isWrapContinuation,
      wrapsToNext,
    });
    const rows = [
      row("https://example.", false),
      row("com/reference", true),
      row("~/project/file", false),
      row("C:\\repo\\file.ts", false),
      row("PS C:\\repo\\dir 1", false, true),
      row("\\test> ", true),
    ];

    expect(terminalLinkAtPositionWithRange(rows, 0, 8)?.text).toBe("https://example.com/reference");
    expect(terminalLinkAtPositionWithRange(rows, 1, 4)?.text).toBe("https://example.com/reference");
    expect(terminalLinkAtPositionWithRange(rows, 2, 2)?.text).toBe("~/project/file");
    expect(terminalLinkAtPositionWithRange(rows, 3, 4)?.text).toBe("C:\\repo\\file.ts");
    expect(terminalLinkAtPositionWithRange(rows, 4, 13)).toEqual({
      text: "C:\\repo\\dir 1\\test",
      range: { start: { x: 3, y: 4 }, end: { x: 4, y: 5 } },
    });
    expect(terminalLinkAtPositionWithRange(rows, 5, 2)?.text).toBe("C:\\repo\\dir 1\\test");
    expect(terminalLinkAtPositionWithRange(rows, 5, 5)).toBeNull();
    expect(terminalLinkAtPositionWithRange(rows, 1, 4)).toEqual({
      text: "https://example.com/reference",
      range: {
        start: { x: 0, y: 0 },
        end: { x: 12, y: 1 },
      },
    });
  });

  it("refuses links truncated at the viewport edges instead of mis-resolving", () => {
    const row = (text: string, isWrapContinuation: boolean, wrapsToNext = false): GhosttyRow => ({
      cells: Array.from(text.padEnd(16), (character) => cell(character)),
      text: text.trimEnd(),
      isWrapContinuation,
      wrapsToNext,
    });
    const headCut = [row("ple.com/missing", true), row("head", true)];
    expect(terminalLinkAtPositionWithRange(headCut, 0, 4)).toBeNull();
    const tailCut = [row("https://t3.codes", false, true)];
    expect(terminalLinkAtPositionWithRange(tailCut, 0, 8)).toBeNull();
    const complete = [row("https://t3.codes", false), row("", false)];
    expect(terminalLinkAtPositionWithRange(complete, 0, 8)?.text).toBe("https://t3.codes");
    const wideFull: GhosttyRow = {
      cells: [
        { ...cell("🙂"), wide: 1 },
        { ...cell(""), wide: 2 },
        ...Array.from("https://t3.code", (character) => cell(character)),
      ],
      text: "🙂 https://t3.code",
      isWrapContinuation: false,
      wrapsToNext: true,
    };
    expect(terminalLinkAtPositionWithRange([wideFull], 0, 8)).toBeNull();
    const unwrittenTail: GhosttyRow = {
      cells: [
        ...Array.from("https://t3.codes", (character) => cell(character)),
        cell(""),
        cell(""),
      ],
      text: "https://t3.codes",
      isWrapContinuation: false,
      wrapsToNext: false,
    };
    expect(terminalLinkAtPositionWithRange([unwrittenTail], 0, 8)?.text).toBe("https://t3.codes");
  });
});

describe("isTerminalCopyShortcut", () => {
  const event = (overrides: Partial<Parameters<typeof isTerminalCopyShortcut>[0]> = {}) => ({
    altKey: false,
    code: "KeyC",
    ctrlKey: false,
    key: "c",
    metaKey: false,
    shiftKey: false,
    ...overrides,
  });

  it("keeps Ctrl+C available for SIGINT on macOS", () => {
    expect(isTerminalCopyShortcut(event({ ctrlKey: true }), "MacIntel")).toBe(false);
    expect(isTerminalCopyShortcut(event({ metaKey: true }), "MacIntel")).toBe(true);
  });

  it("uses the produced character instead of the physical key position", () => {
    expect(isTerminalCopyShortcut(event({ key: "C", metaKey: true }), "MacIntel")).toBe(true);
    expect(isTerminalCopyShortcut(event({ key: "j", metaKey: true }), "MacIntel")).toBe(false);
  });
});

describe("applyTerminalCopyEvent", () => {
  // regression: #7678 copying a terminal selection produced a blank clipboard
  it("leaves the writeText fallback alive when clipboardData is missing", () => {
    // Electron menu Copy often omits clipboardData.
    expect(applyTerminalCopyEvent("ls -la", null)).toEqual({
      preventDefault: false,
      claimWriteFallback: false,
    });
    expect(applyTerminalCopyEvent("", { setData: vi.fn() })).toEqual({
      preventDefault: false,
      claimWriteFallback: false,
    });
  });

  it("primes the current selection before a copy event with no clipboardData", () => {
    const input = {
      value: "stale",
      selectionStart: 0,
      selectionEnd: 0,
      select() {
        this.selectionStart = 0;
        this.selectionEnd = this.value.length;
      },
    };
    primeTerminalCopyInput(input, "git status");
    expect(applyTerminalCopyEvent("git status", null)).toEqual({
      preventDefault: false,
      claimWriteFallback: false,
    });
    expect(input.value).toBe("git status");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(10);
  });
});

describe("primeTerminalCopyInput", () => {
  it("does not wipe an IME candidate that replaced the primed copy", () => {
    const input = { value: "", select() {} };
    primeTerminalCopyInput(input, "git status");
    input.value = "あ";
    clearPrimedTerminalCopyInput(input, "git status");
    expect(input.value).toBe("あ");
  });
});

describe("isTerminalCompositionKey", () => {
  const event = (
    overrides: Partial<Pick<KeyboardEvent, "isComposing" | "key" | "keyCode">> = {},
  ) => ({
    isComposing: false,
    key: "a",
    keyCode: 65,
    ...overrides,
  });

  it("treats in-progress IME keydowns as composition so the copy primer cannot wipe them", () => {
    expect(isTerminalCompositionKey(event({ isComposing: true }), false)).toBe(true);
    expect(isTerminalCompositionKey(event(), true)).toBe(true);
    expect(isTerminalCompositionKey(event({ key: "Process" }), false)).toBe(true);
    expect(isTerminalCompositionKey(event({ keyCode: 229 }), false)).toBe(true);
  });
});

describe("application mouse reporting", () => {
  it("drops repeated motion reports until another mouse action resets the cell", () => {
    const data = "\u001b[<35;8;4M";
    const report = { data, binary: false };
    const first = resolveTerminalMouseData("motion", report, null);
    expect(first).toEqual({ send: true, nextMotionData: report });

    const duplicate = resolveTerminalMouseData("motion", report, first.nextMotionData);
    expect(duplicate).toEqual({ send: false, nextMotionData: report });

    const press = resolveTerminalMouseData("press", report, duplicate.nextMotionData);
    expect(press).toEqual({ send: true, nextMotionData: null });
    expect(resolveTerminalMouseData("motion", report, press.nextMotionData).send).toBe(true);

    const legacy = { data: "\x1b[M@\x80$", binary: true };
    const utf8 = { ...legacy, binary: false };
    const legacyMotion = resolveTerminalMouseData("motion", legacy, null);
    const utf8Motion = resolveTerminalMouseData("motion", utf8, legacyMotion.nextMotionData);
    expect(utf8Motion.send).toBe(true);
    expect(resolveTerminalMouseData("motion", legacy, utf8Motion.nextMotionData).send).toBe(true);
  });
});

describe("terminalContentOriginY", () => {
  it("keeps the prompt stationary while a drag crosses row boundaries", () => {
    for (let height = 88; height < 104; height += 1) {
      const rows = Math.max(1, Math.floor((height - 8) / 16));
      const origin = terminalContentOriginY(height, 4, rows, 16, true);
      expect(origin + rows * 16).toBe(height - 4);
    }
  });
});

describe("terminalWheelDeltaRows", () => {
  it("accumulates fractional pixel deltas across events", () => {
    let remainder = 0;
    let scrolled = 0;
    for (let index = 0; index < 4; index += 1) {
      const result = terminalWheelDeltaRows({ deltaY: 5, deltaMode: 0 }, 16, 24, remainder);
      remainder = result.remainder;
      scrolled += result.rows;
    }
    expect(scrolled).toBe(1);
    expect(remainder).toBeCloseTo(4 / 16);
  });
});

// regression: #19492 drag selection scrolled one row per tick however far past the edge
describe("terminalSelectionAutoscrollRows", () => {
  it("scrolls more rows per tick the farther the pointer is past an edge", () => {
    const top = 100;
    const bottom = 500;
    expect(terminalSelectionAutoscrollRows(300, top, bottom)).toBe(0);
    expect(terminalSelectionAutoscrollRows(99, top, bottom)).toBe(-1);
    expect(terminalSelectionAutoscrollRows(75, top, bottom)).toBe(-8);
    expect(terminalSelectionAutoscrollRows(501, top, bottom)).toBe(1);
    expect(terminalSelectionAutoscrollRows(525, top, bottom)).toBe(8);
    expect(terminalSelectionAutoscrollRows(550, top, bottom)).toBe(15);
    expect(terminalSelectionAutoscrollRows(2_000, top, bottom)).toBe(15);
  });
});

describe("advanceTerminalSelectionClickSequence", () => {
  it("recognizes stationary double and triple pointer presses without PointerEvent.detail", () => {
    const first = advanceTerminalSelectionClickSequence(null, {
      clientX: 20,
      clientY: 30,
      timeStamp: 1_000,
    });
    const second = advanceTerminalSelectionClickSequence(first, {
      clientX: 22,
      clientY: 29,
      timeStamp: 1_200,
    });
    const third = advanceTerminalSelectionClickSequence(second, {
      clientX: 21,
      clientY: 31,
      timeStamp: 1_400,
    });

    expect([first.count, second.count, third.count]).toEqual([1, 2, 3]);
  });
});
