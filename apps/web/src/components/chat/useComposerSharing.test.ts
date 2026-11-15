import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const mocks = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    serverConfigsAtom: Atom.make(new Map<EnvironmentId, unknown>()),
    permissionAtom: vi.fn(),
    preparedConnectionValueAtom: vi.fn(),
    transportSessionAtom: vi.fn(),
    runAtomCommand: vi.fn(),
  };
});

vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../rpc/atomRegistry", async () => {
  const { AtomRegistry } = await import("effect/reactivity");
  return {
    appAtomRegistry: AtomRegistry.make({
      scheduleTask: (task) => {
        task();
        return () => undefined;
      },
    }),
  };
});
vi.mock("../../state/session", () => ({
  environmentSession: {
    preparedConnectionValueAtom: mocks.preparedConnectionValueAtom,
    transportSessionAtom: mocks.transportSessionAtom,
  },
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { serverConfigsAtom: mocks.serverConfigsAtom },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: mocks.runAtomCommand,
  squashAtomCommandFailure: (result: { error: unknown }) => result.error,
}));
vi.mock("@t3tools/client-runtime/state/composer-storage", async (importOriginal) => {
  const { createComposerPublisher } =
    await importOriginal<typeof import("@t3tools/client-runtime/state/composer-storage")>();
  return {
    createComposerPublisher,
    createComposerStorageAtoms: () => ({ publish: { permissionAtom: mocks.permissionAtom } }),
  };
});
vi.mock("../../lib/backgroundActivityReporter", () => ({ getClientId: () => "this-client" }));
vi.mock("../../composerDraftStore", async () => {
  const { create } = await import("zustand");
  return {
    useComposerDraftStore: create(() => ({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} })),
  };
});
vi.mock("../../promptStashStore", async () => {
  const { create } = await import("zustand");
  return { usePromptStashStore: create(() => ({ entries: [] })) };
});
vi.mock("../../lib/attachmentUploadQueue", async () => {
  const { create } = await import("zustand");
  return {
    useAttachmentUploadStore: create(() => ({ uploadsByImageId: {} })),
    readAttachmentUpload: () => undefined,
  };
});

import { usePromptStashStore } from "../../promptStashStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { startComposerSharing } from "./useComposerSharing";

it("waits for a live session and republishes the latest stash after reconnection without edits", async () => {
  vi.useFakeTimers();
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  vi.stubGlobal("window", new EventTarget());
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  using _registry = { [Symbol.dispose]: () => appAtomRegistry.dispose() };
  const environmentId = EnvironmentId.make("sharing-environment");
  const prepared = Atom.make(Option.some({ environmentId }));
  const transport = Atom.make(AsyncResult.success(Option.none<{ id: number }>()));
  mocks.preparedConnectionValueAtom.mockReturnValue(prepared);
  mocks.transportSessionAtom.mockReturnValue(transport);
  mocks.permissionAtom.mockReturnValue(Atom.make(true));
  appAtomRegistry.set(mocks.serverConfigsAtom, new Map([[environmentId, {}]]));
  const entry = {
    id: "stash",
    environmentId,
    prompt: "original prompt",
    createdAt: "2026-01-01T00:00:00.000Z",
    attachments: [],
    droppedImageNames: [],
  };
  usePromptStashStore.setState({ entries: [entry] });
  let sharedPrompt: string | undefined;
  mocks.runAtomCommand.mockReset().mockImplementation(async (_registry, _command, { input }) => {
    if (Option.isNone(AsyncResult.getOrElse(appAtomRegistry.get(transport), () => Option.none()))) {
      return { _tag: "Failure", error: new Error("FMA is not connected.") };
    }
    sharedPrompt = input.entries[0]?.prompt;
    return { _tag: "Success", value: undefined };
  });
  using _sharing = { [Symbol.dispose]: startComposerSharing() };
  await vi.advanceTimersByTimeAsync(500);
  expect(mocks.runAtomCommand).not.toHaveBeenCalled();

  appAtomRegistry.set(transport, AsyncResult.success(Option.some({ id: 1 })));
  await vi.advanceTimersByTimeAsync(500);
  expect(sharedPrompt).toBe("original prompt");

  appAtomRegistry.set(transport, AsyncResult.success(Option.none()));
  usePromptStashStore.setState({ entries: [{ ...entry, prompt: "updated while offline" }] });
  await vi.advanceTimersByTimeAsync(500);
  expect(sharedPrompt).toBe("original prompt");
  const writesBeforeReconnect = mocks.runAtomCommand.mock.calls.length;

  appAtomRegistry.set(transport, AsyncResult.success(Option.some({ id: 2 })));
  await vi.advanceTimersByTimeAsync(500);
  expect(sharedPrompt).toBe("updated while offline");
  expect(mocks.runAtomCommand).toHaveBeenCalledTimes(writesBeforeReconnect + 1);

  mocks.runAtomCommand.mockImplementationOnce(async () => ({
    _tag: "Failure",
    error: new Error("FMA is not connected."),
  }));
  usePromptStashStore.setState({ entries: [{ ...entry, prompt: "retry after interruption" }] });
  await vi.advanceTimersByTimeAsync(500);
  expect(sharedPrompt).toBe("updated while offline");

  appAtomRegistry.set(transport, AsyncResult.success(Option.some({ id: 3 })));
  await vi.advanceTimersByTimeAsync(500);
  expect(sharedPrompt).toBe("retry after interruption");
});
