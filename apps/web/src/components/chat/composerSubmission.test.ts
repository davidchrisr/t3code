import {
  ProviderDriverKind,
  ProviderInstanceId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  blocksCodexFeedback,
  isComposerSubmissionBlocked,
  submitComposerDraft,
} from "./composerSubmission";

it("keeps /feedback local whenever any actual target is Codex", () => {
  const codex = {
    instanceId: ProviderInstanceId.make("work"),
    driverKind: ProviderDriverKind.make("codex"),
  };
  const other = {
    instanceId: ProviderInstanceId.make("personal"),
    driverKind: ProviderDriverKind.make("claudeAgent"),
  };
  const providers = [codex, other];
  const a = createModelSelection(other.instanceId, "a");
  const b = createModelSelection(other.instanceId, "b");
  const c = createModelSelection(codex.instanceId, "c");
  expect(blocksCodexFeedback("/feedback", codex.driverKind, null, providers)).toBe(true);
  expect(blocksCodexFeedback("/feedback issue", other.driverKind, [a, c], providers)).toBe(true);
  expect(blocksCodexFeedback("/feedback", codex.driverKind, [a, b], providers)).toBe(false);
  expect(blocksCodexFeedback("Explain /feedback", codex.driverKind, null, providers)).toBe(false);
});

describe("submitComposerDraft", () => {
  it("keeps an oversized draft editable and sends a corrected follow-up", () => {
    let draft = "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1);
    let validationMessage: string | null = null;
    const dispatchedDrafts: string[] = [];
    const preventDefault = vi.fn();

    const submit = () => {
      const result = submitComposerDraft({
        prompt: draft,
        submissionTarget: "provider-turn",
        event: { preventDefault },
        onSend: () => {
          dispatchedDrafts.push(draft);
        },
      });
      validationMessage = result.validationMessage;
    };

    submit();

    expect(dispatchedDrafts).toEqual([]);
    expect(draft).toHaveLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1);
    expect(validationMessage).toBe(
      "Prompt is 1 character over the 120,000-character limit. Shorten or split it before sending.",
    );
    expect(preventDefault).toHaveBeenCalledOnce();

    draft = "Corrected prompt";
    submit();

    expect(dispatchedDrafts).toEqual(["Corrected prompt"]);
    expect(validationMessage).toBeNull();
  });

  it("does not finish submission when the send boundary rejects composed provider input", () => {
    const preventDefault = vi.fn();

    const result = submitComposerDraft({
      prompt: "Sendable raw draft",
      submissionTarget: "provider-turn",
      event: { preventDefault },
      onSend: () => false,
    });

    expect(result).toEqual({ validationMessage: null, didDispatch: false });
    expect(preventDefault).toHaveBeenCalledOnce();
  });
});

describe("isComposerSubmissionBlocked", () => {
  const sendBlocked = {
    noProviderAvailable: true,
    sendDisabledReason: "Messages loading",
    attachmentBlockReason: null,
    environmentUnavailable: false,
  };

  // regression: #9318
  it("lets a pending answer through while provider-turn sends are blocked", () => {
    expect(
      isComposerSubmissionBlocked({ ...sendBlocked, submissionTarget: "pending-user-input" }),
    ).toBe(false);
    expect(isComposerSubmissionBlocked({ ...sendBlocked, submissionTarget: "provider-turn" })).toBe(
      true,
    );
  });
});
