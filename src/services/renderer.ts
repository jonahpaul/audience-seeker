// The renderer service (docs/decisions/0013, "Design" and part A; contracts C08, C12).
//
// Turns the address of a `rendered-page` source into the HTML of the finished page, once the
// source's `wait_for` selector has appeared. Everything after that is the page adapter of
// docs/decisions/0011. The run treats this service as optional: it looks it up only when it
// meets a selected rendered-page source, so a run that reads none does not need one.
//
// A failure carries only its class: never the address, the selector or anything from the page.
import type { Effect } from 'effect';
import { Context } from 'effect';

export interface RenderRequest {
  readonly url: string;
  readonly waitFor: string;
}

export interface RenderFailure {
  readonly _tag: 'RenderFailure';
  readonly errorClass: 'network' | 'timeout' | 'too_large' | 'internal';
}

export class Renderer extends Context.Service<
  Renderer,
  { readonly render: (request: RenderRequest) => Effect.Effect<string, RenderFailure> }
>()('services/Renderer') {}
