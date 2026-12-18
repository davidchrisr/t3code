import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS prompt_suggestions (
      id INTEGER PRIMARY KEY,
      thread_id TEXT NOT NULL UNIQUE REFERENCES orchestration_v2_projection_threads(thread_id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      text TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS prompt_suggestions_thread_deleted
    AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
    WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
    BEGIN
      DELETE FROM prompt_suggestions WHERE thread_id = NEW.thread_id;
    END
  `;
});
