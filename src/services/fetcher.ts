// The fetcher service (docs/decisions/0006, "Services"; contracts C08, C09).
//
// One GET of one address, with the source's stored markers and, for a keyed source, its
// credential (docs/decisions/0015), which only the fetcher adds to the address. The production
// layer is in src/layers/fetcher-live.ts; tests replace it with a layer that answers from a map.
// A failure carries only its class: never the address, a status text or anything from the answer.
import type { Effect } from 'effect';
import { Context } from 'effect';

export interface FetchRequest {
  readonly url: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
  /**
   * Added to the query by the fetcher at the moment of the request, and nowhere else
   * (docs/decisions/0015, rule 4). A request that carries one follows no redirect.
   */
  readonly credential?: { readonly param: string; readonly value: string };
}

export type FetchResponse =
  | {
      readonly _tag: 'Fetched';
      readonly body: string;
      readonly etag: string | null;
      readonly lastModified: string | null;
    }
  | { readonly _tag: 'NotModified' };

export interface FetchFailure {
  readonly _tag: 'FetchFailure';
  readonly errorClass:
    | 'network'
    | 'timeout'
    | 'http_client_error'
    | 'rate_limited' // a final 429 (docs/decisions/0012)
    | 'http_server_error'
    | 'too_large';
}

export class Fetcher extends Context.Service<
  Fetcher,
  {
    readonly fetch: (request: FetchRequest) => Effect.Effect<FetchResponse, FetchFailure>;
  }
>()('services/Fetcher') {}
