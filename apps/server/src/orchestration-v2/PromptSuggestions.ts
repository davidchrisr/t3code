import { type OrchestrationV2PromptSuggestion, RunId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { shellRunFilters } from "./shellRunFilters.ts";

const MAX_PROMPT_SUGGESTIONS = 256;

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<ThreadId>();
  const { isSilentShellRun } = shellRunFilters(sql);

  // Like latestExecutedRun, count failures before launch but skip queued turns
  // cancelled before they started (e.g. promoted to Steer).
  const latestRun = (threadId: ThreadId) => sql`
    SELECT r.run_id FROM orchestration_v2_projection_runs r
    WHERE r.thread_id = ${threadId} AND r.status NOT IN ('queued', 'rolled_back')
      AND NOT (r.status = 'cancelled' AND json_extract(r.payload_json, '$.startedAt') IS NULL)
      AND NOT ${isSilentShellRun("r")}
    ORDER BY r.ordinal DESC LIMIT 1
  `;

  const save = Effect.fn("PromptSuggestions.save")(function* (
    threadId: ThreadId,
    suggestion: NonNullable<OrchestrationV2PromptSuggestion>,
  ) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        // Providers can withdraw a draft prediction. A late withdrawal must not
        // erase the next turn's suggestion.
        if (suggestion.text === "") {
          const removed = yield* sql`
            DELETE FROM prompt_suggestions WHERE thread_id = ${threadId} AND run_id = ${suggestion.runId}
            RETURNING id
          `;
          if (removed.length > 0)
            yield* sql.afterCommit(PubSub.publish(changes, threadId).pipe(Effect.asVoid));
          return;
        }
        // Replacing the row gives it a fresh integer key, keeping eviction in write order.
        const written = yield* sql`
          INSERT OR REPLACE INTO prompt_suggestions (thread_id, run_id, text)
          SELECT thread_id, ${suggestion.runId}, ${suggestion.text}
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId} AND deleted_at IS NULL
            AND ${suggestion.runId} = (${latestRun(threadId)})
          RETURNING id
        `;
        if (written.length === 0) return;
        const evicted = yield* sql<{ readonly thread_id: ThreadId }>`
          DELETE FROM prompt_suggestions WHERE id IN (
            SELECT id FROM prompt_suggestions ORDER BY id DESC LIMIT -1 OFFSET ${MAX_PROMPT_SUGGESTIONS}
          ) RETURNING thread_id
        `;
        yield* sql.afterCommit(
          PubSub.publishAll(changes, [threadId, ...evicted.map((row) => row.thread_id)]).pipe(
            Effect.asVoid,
          ),
        );
      }),
    );
  });

  const read = Effect.fn("PromptSuggestions.read")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ readonly run_id: string; readonly text: string }>`
      SELECT run_id, text FROM prompt_suggestions
      WHERE thread_id = ${threadId} AND run_id = (${latestRun(threadId)})
    `;
    return row ? { runId: RunId.make(row.run_id), text: row.text } : null;
  });

  const subscribe = (threadId: ThreadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a write during the initial query cannot be missed.
        const queue = yield* PubSub.subscribe(changes);
        return Stream.concat(Stream.succeed(threadId), Stream.fromSubscription(queue)).pipe(
          Stream.filter((id) => id === threadId),
          Stream.mapEffect((id) =>
            read(id).pipe(
              Effect.catch(() =>
                Effect.logWarning("Could not read prompt suggestion", { threadId }).pipe(
                  Effect.as(null),
                ),
              ),
            ),
          ),
          Stream.changesWith((a, b) => a?.runId === b?.runId && a?.text === b?.text),
        );
      }),
    );

  // The deletion trigger removes the row in the projection transaction.
  const notifyDeleted = (threadId: ThreadId) =>
    sql.afterCommit(PubSub.publish(changes, threadId).pipe(Effect.asVoid));

  return { save, subscribe, notifyDeleted };
});
