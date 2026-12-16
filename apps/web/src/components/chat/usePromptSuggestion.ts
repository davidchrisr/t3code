import type { EnvironmentId, OrchestrationV2Run } from "@t3tools/contracts";
import { detectComposerTrigger } from "@t3tools/shared/composerTrigger";

import type { Thread } from "../../types";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { offeredPromptSuggestion } from "@t3tools/client-runtime/state/thread-activity-announcement";

/**
 * Check the first token before display and recheck the live draft on acceptance.
 * The composer recognizes a command at the first slash and looks ahead to rule out paths.
 */
export function promptSuggestionToAccept(suggestion: string | null, draft = ""): string | null {
  if (suggestion === null || draft.length !== 0) return null;
  const text = suggestion.trimStart();
  return text.startsWith("/") && detectComposerTrigger(text, 1)?.kind === "slash-command"
    ? null
    : suggestion;
}

export function usePromptSuggestion(
  environmentId: EnvironmentId,
  thread: Thread | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
) {
  // Older servers decode the missing setting as false, so true also proves the method exists.
  const enabled = useServerConfigs().get(environmentId)?.settings.promptSuggestionsEnabled === true;
  const { data } = useEnvironmentQuery(
    // A local draft has no run, and so no suggestion, until its first send.
    enabled && thread?.latestRun
      ? orchestrationEnvironment.v2.promptSuggestion({
          environmentId,
          input: { threadId: thread.id },
        })
      : null,
  );
  return promptSuggestionToAccept(
    offeredPromptSuggestion(data, thread?.latestRun, runs)?.text ?? null,
  );
}
