import type { RemoteOpenTarget } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class RemoteOpenTargets extends Context.Service<
  RemoteOpenTargets,
  {
    readonly resolveTargets: () => Effect.Effect<ReadonlyArray<RemoteOpenTarget>>;
    readonly resolveSettledTargets: () => Effect.Effect<ReadonlyArray<RemoteOpenTarget>>;
  }
>()("t3/environment/RemoteOpenTargets") {}

// Client connections must not probe SSH. Explicit SSH routes are resolved by the client.
const noTargets = () => Effect.succeed([]);

export const layer = Layer.succeed(RemoteOpenTargets, {
  resolveTargets: noTargets,
  resolveSettledTargets: noTargets,
});
