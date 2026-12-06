// The production renderer (docs/decisions/0013, "Rules" 1 to 4 and "Part B: the browser").
//
// Turns the https address of a rendered-page source into the HTML of the finished page with a
// headless Chromium driven by Playwright. This is the only module that loads Playwright, and
// only the entry point loads this module, through a dynamic import and only when the run's
// selection contains rendered-page; no default test loads it.
//
// - A browser is started for each configured host, on that host's first render, and every one
//   is closed when the layer's scope ends. Its launch settings (./browser-launch.ts) keep every
//   host name but that host from resolving, block new windows, keep WebRTC off UDP and keep the
//   browser's sandbox on: a preconnect or DNS prefetch, a web socket opened in a worker, a fetch
//   by the download manager or a redirect hop goes around the routing below and still cannot
//   reach another host. A host that is not a plain host name is refused before any browser
//   starts. A browser that has gone, or that stops answering, is dropped; the host's next render
//   starts a new one.
// - Each render gets a new context: downloads off, no permissions, service workers blocked,
//   no stored state, and the WebRTC interfaces removed from every frame before any page script
//   runs. The context is closed in every case, interruption included.
// - The page's own requests are let through only when they are https to the source's host and
//   port; everything else is aborted, web sockets included. The abort code is "aborted", which
//   for a navigation leaves the current document in place instead of an error page.
// - Go to the address, check that every address of the main answer's redirect chain is https on
//   the source's host and port, wait for `wait_for` to be attached, check the page's length,
//   read the finished HTML. The page's load event is not awaited, so a page that never stops
//   loading can still be read.
// - The renderer never clicks, types, scrolls or answers a dialog: a dialog is dismissed, and a
//   page opened anyway is closed. The browser's own name is not changed, so the page can see
//   that it is automated.
// - Every step has a limit: the whole render, and separately creating and closing a context and
//   closing the browsers at the end of the scope, which cannot be interrupted otherwise.
//
// A failure is only its class: never the address, the selector, a status or a browser message.
// A main answer outside 200 to 299, no answer, or a redirect off the source's host, port or
// scheme is `network`; `wait_for` not attached in time, the whole render over its limit, or a
// context that is not created or closed in time is `timeout`; a finished page longer than the
// limit (the string's length) is `too_large`; anything else is `internal`, an address that is
// not https or whose host is not a plain host name among them, refused before a browser starts.
//
// `serve` and `limits` are for tests only. With `serve`, a request to the configured host is
// answered from memory and nothing is let through to the network: what `serve` does not answer
// is aborted, a web socket is always closed, and the browser is started with no host name
// resolving at all, the render's own host included (so a redirect hop, which is not routed,
// always fails).
import { Effect, Layer } from 'effect';
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  chromium,
  errors,
  type LaunchOptions,
  type Request,
  type Response,
  type Route,
  type WebSocketRoute,
} from 'playwright';

import { Renderer, type RenderFailure, type RenderRequest } from '../services/renderer.js';
import {
  chainAllowed,
  launchSettings,
  PEER_TO_PEER_OFF,
  requestAllowed,
  socketAllowed,
} from './browser-launch.js';

export interface Served {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  /** Tests only: extra answer headers, such as `location` for a redirect. */
  readonly headers?: Readonly<Record<string, string>>;
}

export interface RendererLiveOptions {
  /** Tests only: answer a request to the configured host from memory instead of the network. */
  readonly serve?: (url: URL) => Served | null;
  /** Tests only: shorter limits. Production uses 30,000 ms, 45,000 ms and 2,000,000 characters. */
  readonly limits?: {
    readonly waitForMillis: number;
    readonly totalMillis: number;
    readonly maxChars: number;
  };
}

/**
 * Tests only: how a browser is started, and the limits on the steps that cannot be interrupted.
 * Production starts Playwright's Chromium and allows 10,000 ms to create a context and 5,000 ms
 * to close one or to close the browsers at the end of the scope.
 */
export interface RendererSeam {
  readonly launch: (options: LaunchOptions) => Promise<Browser>;
  readonly contextMillis: number;
  readonly closeMillis: number;
}

type Limits = NonNullable<RendererLiveOptions['limits']>;
type Serve = NonNullable<RendererLiveOptions['serve']>;

const PRODUCTION_LIMITS: Limits = {
  waitForMillis: 30_000,
  totalMillis: 45_000,
  maxChars: 2_000_000,
};

const PRODUCTION_SEAM: RendererSeam = {
  launch: (options) => chromium.launch(options),
  contextMillis: 10_000,
  closeMillis: 5_000,
};

/** The close code a blocked web socket gets: policy violation. */
const WEB_SOCKET_BLOCKED = 1008;

const failure = (errorClass: RenderFailure['errorClass']): RenderFailure => ({
  _tag: 'RenderFailure',
  errorClass,
});

/** Thrown inside a render to end it with a class. Carries nothing else. */
class Stop extends Error {
  constructor(readonly errorClass: RenderFailure['errorClass']) {
    super(errorClass);
  }
}

/** The class of anything a render threw. A browser message is never read. */
const classOf = (error: unknown): RenderFailure => {
  if (error instanceof Stop) return failure(error.errorClass);
  if (error instanceof errors.TimeoutError) return failure('timeout');
  return failure('internal');
};

/** The address when it may be rendered: https, with no user or password. */
const renderTarget = (text: string): URL | null => {
  const url = URL.parse(text);
  if (url === null || url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  return url;
};

/** Answers one request of the page: let through, answered from memory, or aborted. */
const routeRequest = async (
  route: Route,
  host: string,
  serve: Serve | undefined,
): Promise<void> => {
  try {
    const text = route.request().url();
    if (!requestAllowed(text, host)) return await route.abort('aborted');
    if (serve === undefined) return await route.continue();
    let served: Served | null = null;
    try {
      served = serve(new URL(text));
    } catch {
      served = null;
    }
    if (served === null) return await route.abort('aborted');
    return await route.fulfill({
      status: served.status,
      contentType: served.contentType,
      headers: { ...served.headers },
      body: served.body,
    });
  } catch {
    // The context is closing: the request goes with it.
  }
};

/** Connects a web socket to the configured host over wss; closes every other one. */
const routeWebSocket = (socket: WebSocketRoute, host: string, serve: Serve | undefined): void => {
  try {
    if (serve === undefined && socketAllowed(socket.url(), host)) {
      socket.connectToServer();
      return;
    }
    socket.close({ code: WEB_SOCKET_BLOCKED }).catch(() => undefined);
  } catch {
    // The context is closing: the socket goes with it.
  }
};

/** A fresh context: no downloads, no permissions, no service workers, no stored state. */
const contextOptions = (): BrowserContextOptions => ({
  acceptDownloads: false,
  permissions: [],
  serviceWorkers: 'block',
});

/** Every address of the main answer's redirect chain, the final one first. */
const chainOf = (response: Response): ReadonlyArray<string> => {
  const chain = [response.url()];
  let hop: Request | null = response.request();
  while (hop !== null) {
    chain.push(hop.url());
    hop = hop.redirectedFrom();
  }
  return chain;
};

/** One render inside a fresh context: route, go, check, wait, measure, read. */
const renderIn = async (
  context: BrowserContext,
  target: URL,
  waitFor: string,
  limits: Limits,
  serve: Serve | undefined,
  signal: AbortSignal,
): Promise<string> => {
  const host = target.host;
  await context.addInitScript({ content: PEER_TO_PEER_OFF });
  await context.route(
    () => true,
    (route) => routeRequest(route, host, serve),
  );
  await context.routeWebSocket(
    () => true,
    (socket) => routeWebSocket(socket, host, serve),
  );
  context.on('dialog', (dialog) => {
    dialog.dismiss().catch(() => undefined);
  });

  const page = await context.newPage();
  // New windows are blocked at launch; a page that is opened anyway is not read and not kept.
  context.on('page', (other) => {
    if (other !== page) other.close().catch(() => undefined);
  });

  // A navigation that fails without an answer (aborted, refused, not resolved) is `network`.
  const response = await page
    .goto(target.href, { waitUntil: 'commit', timeout: limits.totalMillis, signal })
    .catch((error: unknown) => {
      throw error instanceof errors.TimeoutError ? error : new Stop('network');
    });
  if (response === null || !response.ok()) throw new Stop('network');
  // Redirect hops are not routed: the whole chain must stay on the source's host, port and https.
  if (!chainAllowed(chainOf(response), host)) throw new Stop('network');

  // `css=` keeps the configured selector a CSS selector for Playwright's selector engines.
  await page
    .locator(`css=${waitFor}`)
    .first()
    .waitFor({ state: 'attached', timeout: limits.waitForMillis, signal });

  // The length first, so that a page over the limit is never copied out of the browser. The
  // page could lie about it; the finished HTML is measured again below.
  const length = await page.evaluate(() => document.documentElement.outerHTML.length);
  if (length > limits.maxChars) throw new Stop('too_large');
  const html = await page.content();
  if (html.length > limits.maxChars) throw new Stop('too_large');
  return html;
};

/**
 * The live renderer with a given seam. Tests only; production uses `RendererLive`.
 *
 * A host's browser is started by that host's first render; every browser is closed when the
 * layer's scope ends, and a render after that fails with `internal`.
 */
export const rendererLiveWith = (
  options: RendererLiveOptions,
  seam: RendererSeam,
): Layer.Layer<Renderer> =>
  Layer.effect(
    Renderer,
    Effect.gen(function* () {
      const limits = options.limits ?? PRODUCTION_LIMITS;
      const serve = options.serve;
      // One browser per configured host and port: its launch settings name the one that resolves.
      const browsers = new Map<string, Promise<Browser>>();
      let ended = false;

      const browserFor = (key: string, started: () => Promise<Browser>): Promise<Browser> => {
        const running = browsers.get(key);
        if (running !== undefined) return running;
        const launching = started();
        browsers.set(key, launching);
        // A browser that failed to start, or has gone, is started again by the next render.
        const forget = (): void => {
          if (browsers.get(key) === launching) browsers.delete(key);
        };
        launching.then((ready) => ready.on('disconnected', forget), forget);
        return launching;
      };

      /** Drops a host's browser that stopped answering and starts closing it, without waiting. */
      const abandon = (key: string, launching: Promise<Browser>): void => {
        if (browsers.get(key) === launching) browsers.delete(key);
        launching.then((ready) => ready.close()).catch(() => undefined);
      };

      /** `step` with a limit; past it the host's browser is dropped and the render is `timeout`. */
      const bounded = <A>(
        step: Effect.Effect<A, RenderFailure>,
        millis: number,
        key: string,
        launching: Promise<Browser>,
      ): Effect.Effect<A, RenderFailure> =>
        step.pipe(
          Effect.timeoutOrElse({
            duration: millis,
            orElse: () =>
              Effect.sync(() => abandon(key, launching)).pipe(
                Effect.andThen(Effect.fail(failure('timeout'))),
              ),
          }),
        );

      // The scope's end returns within the close limit, whether or not every browser has closed.
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          ended = true;
          const started = [...browsers.values()];
          browsers.clear();
          await Promise.all(
            started.map(async (launching) => {
              const ready = await launching.catch(() => undefined);
              await ready?.close().catch(() => undefined);
            }),
          );
        }).pipe(Effect.timeoutOrElse({ duration: seam.closeMillis, orElse: () => Effect.void })),
      );

      const render = (request: RenderRequest): Effect.Effect<string, RenderFailure> =>
        Effect.gen(function* () {
          const target = renderTarget(request.url);
          if (target === null) return yield* Effect.fail(failure('internal'));
          // The host with its port: the browser's key, as its resolver rule names both.
          const key = target.host;
          const port = target.port === '' ? 443 : Number(target.port);
          const mode = serve === undefined ? 'live' : 'served';
          const settings = launchSettings(target.hostname, port, mode);
          if (settings === null || ended) return yield* Effect.fail(failure('internal'));
          const launching = browserFor(key, () =>
            seam.launch({
              headless: true,
              timeout: limits.totalMillis,
              args: [...settings.args],
              ignoreDefaultArgs: [...settings.ignoreDefaultArgs],
              chromiumSandbox: settings.chromiumSandbox,
            }),
          );
          const ready = yield* Effect.tryPromise({
            try: () => launching,
            catch: () => failure('internal'),
          });
          return yield* Effect.acquireUseRelease(
            bounded(
              Effect.tryPromise({
                try: () => ready.newContext(contextOptions()),
                catch: () => failure('internal'),
              }),
              seam.contextMillis,
              key,
              launching,
            ),
            (context) =>
              Effect.tryPromise({
                try: (signal) => renderIn(context, target, request.waitFor, limits, serve, signal),
                catch: classOf,
              }),
            (context) =>
              bounded(
                Effect.promise(() => context.close().catch(() => undefined)),
                seam.closeMillis,
                key,
                launching,
              ),
          );
        }).pipe(
          Effect.timeoutOrElse({
            duration: limits.totalMillis,
            orElse: () => Effect.fail(failure('timeout')),
          }),
        );

      return { render };
    }),
  );

/** The live renderer. */
export const RendererLive = (options: RendererLiveOptions = {}): Layer.Layer<Renderer> =>
  rendererLiveWith(options, PRODUCTION_SEAM);
