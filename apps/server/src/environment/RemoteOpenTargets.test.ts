import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as RemoteOpenTargets from "./RemoteOpenTargets.ts";

it.effect("resolves initial and refreshed editor targets without network or process services", () =>
  Effect.gen(function* () {
    const targets = yield* RemoteOpenTargets.RemoteOpenTargets;
    assert.deepEqual(yield* targets.resolveTargets(), []);
    assert.deepEqual(yield* targets.resolveSettledTargets(), []);
  }).pipe(Effect.provide(RemoteOpenTargets.layer)),
);
