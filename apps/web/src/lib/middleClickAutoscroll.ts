import { isEditableFocused } from "./editableFocus";
import { observeResize } from "./observeResize";
import { isElementOfAnyWindow } from "./ownerWindow";

export const MIDDLE_CLICK_SCROLL_UP = "t3:middle-click-scroll-up";

const OWN_MIDDLE_CLICK = [
  "a[href]",
  "button",
  '[role="button"]:not([data-sidebar-row])',
  '[role="link"]',
  '[role="tab"]',
  "[data-right-panel-tabbar]",
  "[data-thread-terminal-drawer]",
  "[data-server-browser-surface]",
  "[data-browser-surface-slot]",
  "webview",
  "iframe",
].join(",");

function scrollTarget(event: MouseEvent): Element | undefined {
  const path = event.composedPath().filter(isElementOfAnyWindow);
  if (isEditableFocused(path[0]) || path.some((element) => element.matches(OWN_MIDDLE_CLICK))) {
    return;
  }
  let emptyPane: Element | undefined;
  for (const element of path) {
    if (element.clientHeight === 0) continue;
    const { overflowY } = element.ownerDocument.defaultView!.getComputedStyle(element);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    if (element.scrollHeight > element.clientHeight) return element;
    emptyPane ??= element;
  }
  return emptyPane;
}

// Firefox's default curve, in CSS pixels per millisecond. clientY already accounts for display scale.
function velocity(distance: number): number {
  const offset = Math.abs(distance) / 12;
  return offset <= 1 ? 0 : (Math.sign(distance) * (offset ** 1.5 - 1)) / 20;
}

function begin(view: Window, target: Element, start: MouseEvent, controller: AbortController) {
  const { document } = view;
  const overlay = document.createElement("div");
  overlay.className =
    "pointer-events-auto fixed inset-0 z-[2147483647] cursor-ns-resize select-none [-webkit-app-region:no-drag]";
  overlay.setAttribute("aria-hidden", "true");
  const marker = document.createElement("div");
  marker.className =
    "absolute flex size-6 -translate-1/2 flex-col items-center justify-center gap-1 rounded-full border border-border bg-popover text-popover-foreground shadow-md before:size-1.5 before:rotate-45 before:border-t-2 before:border-l-2 after:size-1.5 after:rotate-45 after:border-r-2 after:border-b-2";
  marker.style.left = `${start.clientX}px`;
  marker.style.top = `${start.clientY}px`;
  overlay.append(marker);
  document.body.append(overlay);

  const options = { signal: controller.signal, capture: true };
  let frame: number | undefined;
  let lastTime = 0;
  let remainder = 0;
  let speed = 0;
  let dragged = false;
  let notifiedUp = false;
  let stopWatchingSizes: (() => void) | undefined;

  const stop = () => controller.abort();
  // A virtual list can grow in place or prepend rows and restore its scroll offset.
  // Wait for those changes at the edge instead of requesting frames against a clamp.
  const content = new MutationObserver((records) => {
    if (records.some((record) => record.target === target)) watchSizes();
    resume();
  });
  function watchSizes() {
    stopWatchingSizes?.();
    stopWatchingSizes = observeResize([target, ...target.children], resume);
  }
  function waitAtEdge() {
    if (stopWatchingSizes) return;
    watchSizes();
    content.observe(target, { childList: true, subtree: true, characterData: true });
    target.addEventListener("scroll", resume, { passive: true, signal: controller.signal });
  }
  function stopWaiting() {
    if (!stopWatchingSizes) return;
    stopWatchingSizes();
    stopWatchingSizes = undefined;
    content.disconnect();
    target.removeEventListener("scroll", resume);
  }
  function resume() {
    if (frame !== undefined || speed === 0 || controller.signal.aborted) return;
    if (!target.isConnected) return stop();
    if (
      stopWatchingSizes &&
      (target.clientHeight === 0 ||
        (speed < 0
          ? target.scrollTop <= 0
          : target.scrollTop + target.clientHeight >= target.scrollHeight))
    )
      return;
    lastTime = view.performance.now();
    frame = view.requestAnimationFrame(tick);
  }
  controller.signal.addEventListener(
    "abort",
    () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      stopWaiting();
      overlay.remove();
    },
    { once: true },
  );

  function tick(time: number) {
    frame = undefined;
    if (!target.isConnected) return stop();
    if (speed === 0) return;
    if (target.clientHeight === 0) return waitAtEdge();
    // Keep subpixel motion at low speeds, but don't jump after a stalled frame.
    remainder += speed * Math.max(0, Math.min(time - lastTime, 100));
    lastTime = time;
    const pixels = Math.trunc(remainder);
    if (pixels !== 0) {
      remainder -= pixels;
      const before = target.scrollTop;
      target.scrollBy({ top: pixels, behavior: "instant" });
      if (target.scrollTop === before) return waitAtEdge();
      stopWaiting();
      // Only the pane that actually moved should stop following streamed content.
      if (!notifiedUp && target.scrollTop < before) {
        notifiedUp = true;
        target.dispatchEvent(new Event(MIDDLE_CLICK_SCROLL_UP));
      }
    }
    frame = view.requestAnimationFrame(tick);
  }

  view.addEventListener(
    "mousemove",
    (event) => {
      const next = velocity(event.clientY - start.clientY);
      if (Math.sign(next) !== Math.sign(speed)) {
        notifiedUp = false;
        overlay.style.cursor = next < 0 ? "n-resize" : next > 0 ? "s-resize" : "ns-resize";
        remainder = 0;
      }
      speed = next;
      if (speed === 0) return stopWaiting();
      dragged = true;
      resume();
    },
    options,
  );
  // Releasing after a drag ends scrolling. A stationary click leaves it latched.
  view.addEventListener(
    "mouseup",
    (event) => {
      if (event.button === 1 && dragged) stop();
    },
    options,
  );
  view.addEventListener(
    "mousedown",
    (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      stop();
    },
    options,
  );
  view.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      stop();
    },
    options,
  );
  view.addEventListener("wheel", stop, options);
  view.addEventListener("blur", stop, { signal: controller.signal });
  view.addEventListener("pagehide", stop, options);
  document.addEventListener("mouseleave", stop, { signal: controller.signal });
}

export function installMiddleClickAutoscroll(view: Window): () => void {
  // A thread pop-out is an about:blank document owned by the main Electron renderer.
  if (window.desktopBridge?.getClientPlatform() !== "darwin") return () => {};
  let active: AbortController | undefined;
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 1 || event.defaultPrevented) return;
    const target = scrollTarget(event);
    if (!target) return;
    event.preventDefault();
    active = new AbortController();
    begin(view, target, event, active);
  };
  view.addEventListener("mousedown", onMouseDown);
  return () => {
    view.removeEventListener("mousedown", onMouseDown);
    active?.abort();
  };
}
