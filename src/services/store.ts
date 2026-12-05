// The store service (docs/decisions/0006, "Services"; contracts C11, C14).
//
// Text files under the private repository's root, addressed by a relative path with '/'
// between segments. The production layers are in src/layers/store-live.ts; tests replace them
// with an in-memory store. A failure carries no path and no system message.
import type { Effect } from 'effect';
import { Context } from 'effect';

export interface StoreFailure {
  readonly _tag: 'StoreFailure';
}

export class Store extends Context.Service<
  Store,
  {
    /** The whole text of the file, or null when it does not exist. */
    readonly read: (path: string) => Effect.Effect<string | null, StoreFailure>;
    /** Replaces the whole file, atomically. */
    readonly write: (path: string, text: string) => Effect.Effect<void, StoreFailure>;
  }
>()('services/Store') {}
