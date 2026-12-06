// Shared helpers of the browser test tier (docs/decisions/0013, "Part B: the browser"). Not a test
// file: the tier's config runs only `*.browser.test.ts`.
//
// No helper uses the network. Pages are invented https addresses under .example, answered from
// memory through the renderer's `serve` option; the only sockets the tests open themselves are
// loopback listeners on 127.0.0.1, used to show that nothing reaches them.
import { execFileSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  createServer as createPlainServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Effect, Result } from 'effect';
import { type Browser, chromium, type LaunchOptions } from 'playwright';

import type { PageMapping } from '../../src/domain/config.js';
import {
  RendererLive,
  type RendererLiveOptions,
  type RendererSeam,
  rendererLiveWith,
  type Served,
} from '../../src/layers/renderer-live.js';
import { Renderer, type RenderFailure } from '../../src/services/renderer.js';

export const HOST = 'notices.brackenford.example';
export const BASE = `https://${HOST}`;
export const LIST_URL = `${BASE}/list`;
export const WAIT_FOR = 'table.list tr.entry';
export const MAPPING: PageMapping = {
  container: 'table.list',
  item: 'tr.entry',
  title: 'td.title',
  link: 'a',
};

export interface Limits {
  readonly waitForMillis: number;
  readonly totalMillis: number;
  readonly maxChars: number;
}

export const LIMITS: Limits = { waitForMillis: 5_000, totalMillis: 15_000, maxChars: 200_000 };

export type Render = (url: string, waitFor?: string) => Effect.Effect<string, RenderFailure>;
type Pages = Readonly<Record<string, Served | (() => Served)>>;

export const html = (body: string, status = 200): Served => ({
  status,
  contentType: 'text/html; charset=utf-8',
  body,
});

export const script = (body: string): Served => ({
  status: 200,
  contentType: 'text/javascript',
  body,
});

/** A redirect answer to `location`. */
export const redirect = (location: string, status = 302): Served => ({
  status,
  contentType: 'text/plain',
  headers: { location },
  body: '',
});

/** A small site on HOST: the pages by path, and every address `serve` was asked for. */
export const site = (pages: Pages) => {
  const asked: Array<URL> = [];
  const serve = (url: URL): Served | null => {
    asked.push(url);
    if (url.host !== HOST) return null;
    const answer = pages[url.pathname];
    if (answer === undefined) return null;
    return typeof answer === 'function' ? answer() : answer;
  };
  return { asked, serve };
};

/**
 * Runs `use` with the live renderer of `options` (or the given seam) in one scope. Every browser
 * it started is closed when the scope ends, whether `use` succeeds or fails.
 */
export const withRenderer = <A, E>(
  options: RendererLiveOptions,
  use: (render: Render) => Effect.Effect<A, E>,
  seam?: RendererSeam,
): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const renderer = yield* Renderer;
      return yield* use((url, waitFor = WAIT_FOR) => renderer.render({ url, waitFor }));
    }).pipe(
      Effect.provide(seam === undefined ? RendererLive(options) : rendererLiveWith(options, seam)),
    ),
  );

/** One render in its own scope. */
export const renderOnce = (
  serve: (url: URL) => Served | null,
  url = LIST_URL,
  limits: Limits = LIMITS,
  waitFor = WAIT_FOR,
): Promise<Result.Result<string, RenderFailure>> =>
  withRenderer({ serve, limits }, (render) => Effect.result(render(url, waitFor)));

export const classOf = (result: Result.Result<string, RenderFailure>): string =>
  Result.isFailure(result) ? result.failure.errorClass : 'ok';

export const htmlOf = (result: Result.Result<string, RenderFailure>): string => {
  if (Result.isFailure(result)) throw new Error(`render failed: ${result.failure.errorClass}`);
  return result.success;
};

/** The lines a page wrote into its `#log`. */
export const logOf = (finished: string): ReadonlyArray<string> =>
  [...finished.matchAll(/<p class="log">([^<]*)<\/p>/g)].map((match) => match[1] ?? '');

/** The browser processes this test process has running. */
export const browsers = (): number =>
  process.getActiveResourcesInfo().filter((name) => name === 'ProcessWrap').length;

export interface BrowserFlags {
  readonly pid: number;
  readonly rule: string; // the host resolver rule, `(none)` without one
  readonly blocksNewWindows: boolean;
  readonly webrtcProxiedUdpOnly: boolean;
  readonly sandboxOff: boolean; // Playwright adds --no-sandbox when the sandbox is off
  readonly popupBlockingOff: boolean;
}

/**
 * The launch switches of each browser this process started, read from its command line, so the
 * renderer's own launch is observed rather than rebuilt.
 */
export const runningBrowsers = (): ReadonlyArray<BrowserFlags> =>
  execFileSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,args='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((match) => match !== null)
    .filter(
      (match) => Number(match[2]) === process.pid && match[3]?.includes('chrome-headless-shell'),
    )
    .map((match) => {
      const args = ` ${match[3] ?? ''} `;
      return {
        pid: Number(match[1]),
        rule: /--host-resolver-rules=(.*?)(?= --[a-z]| about:blank| $)/.exec(args)?.[1] ?? '(none)',
        blocksNewWindows: args.includes(' --block-new-web-contents '),
        webrtcProxiedUdpOnly: args.includes(
          ' --force-webrtc-ip-handling-policy=disable_non_proxied_udp ',
        ),
        sandboxOff: args.includes(' --no-sandbox '),
        popupBlockingOff: args.includes(' --disable-popup-blocking '),
      };
    });

/** The browsers started since `before` (a list taken earlier with `runningBrowsers`). */
export const browsersSince = (before: ReadonlyArray<BrowserFlags>): ReadonlyArray<BrowserFlags> => {
  const known = new Set(before.map((flags) => flags.pid));
  return runningBrowsers().filter((flags) => !known.has(flags.pid));
};

/** The launch switches a renderer browser must have; `rule` is the expected resolver rule. */
export const expectedFlags = (rule: string) => ({
  rule,
  blocksNewWindows: true,
  webrtcProxiedUdpOnly: true,
  sandboxOff: false,
  popupBlockingOff: false,
});

export const flagsOf = (flags: BrowserFlags) => ({
  rule: flags.rule,
  blocksNewWindows: flags.blocksNewWindows,
  webrtcProxiedUdpOnly: flags.webrtcProxiedUdpOnly,
  sandboxOff: flags.sandboxOff,
  popupBlockingOff: flags.popupBlockingOff,
});

/** The rule of test mode: no host name resolves, the configured one included. */
export const NOTHING_RESOLVES = 'MAP * ~NOTFOUND';

export interface Listener {
  readonly port: number;
  /** TCP connections accepted and UDP datagrams received so far. */
  readonly seen: () => { readonly tcp: number; readonly udp: number };
  readonly close: () => Promise<void>;
}

/** A TCP listener and a UDP socket on one loopback port, counting what reaches them. */
export const loopbackListener = async (): Promise<Listener> => {
  let tcp = 0;
  let udp = 0;
  const server = createServer((socket) => {
    tcp += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const datagrams = createSocket('udp4');
  datagrams.on('message', () => {
    udp += 1;
  });
  await new Promise<void>((resolve) => datagrams.bind(port, '127.0.0.1', resolve));
  return {
    port,
    seen: () => ({ tcp, udp }),
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => datagrams.close(() => resolve()));
    },
  };
};

const rows = (count: number): string =>
  Array.from(
    { length: count },
    (_, i) =>
      `<tr class="entry"><td class="title">Entry ${i + 1}</td>` +
      `<td><a href="/notice/${i + 1}">Details</a></td></tr>`,
  ).join('');

export const LIST = `<table class="list"><tbody>${rows(3)}</tbody></table>`;

/** A page with the log, the given head and inline script, and a body. */
export const page = (options: { head?: string; body?: string; script?: string }): string =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Brackenford notices</title>` +
  `${options.head ?? ''}</head><body><div id="log"></div>${options.body ?? ''}` +
  `<script>
const log = (line) => {
  const p = document.createElement('p');
  p.className = 'log';
  p.textContent = line;
  document.getElementById('log').appendChild(p);
};
const showList = () => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(LIST)});
${options.script ?? ''}
</script></body></html>`;

/** Waits, in real time, until `ready()` holds or `capMillis` has passed; gives the last value. */
export const until = (ready: () => boolean, capMillis: number): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const deadline = Date.now() + capMillis;
    while (!ready() && Date.now() < deadline) yield* Effect.sleep('20 millis');
    return ready();
  });

/** A loopback web server: its port, the `host path` of every request, and how to stop it. */
export interface WebServer {
  readonly port: number;
  readonly hits: ReadonlyArray<string>;
  readonly close: () => Promise<void>;
}

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

let certificate: { readonly key: Buffer; readonly cert: Buffer } | undefined;

/** A self-signed certificate for an invented name, made once per run by the local openssl. */
const testCertificate = (): { readonly key: Buffer; readonly cert: Buffer } => {
  if (certificate !== undefined) return certificate;
  const dir = mkdtempSync(join(tmpdir(), 'renderer-tls-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=tls.invented.example',
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
      ],
      { stdio: 'ignore' },
    );
    certificate = {
      key: readFileSync(join(dir, 'key.pem')),
      cert: readFileSync(join(dir, 'cert.pem')),
    };
    return certificate;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const startServer = async (
  create: (
    handler: Handler,
  ) => ReturnType<typeof createPlainServer> | ReturnType<typeof createTlsServer>,
  handler: Handler,
): Promise<WebServer> => {
  const hits: Array<string> = [];
  const server = create((request, response) => {
    hits.push(`${request.headers.host ?? ''} ${request.url ?? ''}`);
    handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    port,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

/** An https server on 127.0.0.1 with a self-signed certificate. */
export const loopbackTls = (handler: Handler): Promise<WebServer> =>
  startServer((h) => createTlsServer(testCertificate(), h), handler);

/** A plain http server on 127.0.0.1. */
export const loopbackPlain = (handler: Handler): Promise<WebServer> =>
  startServer((h) => createPlainServer(h), handler);

/** Answers with an HTML page. */
export const answerPage = (response: ServerResponse, body: string): void => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(body);
};

/** Answers with a redirect. */
export const answerRedirect = (response: ServerResponse, location: string): void => {
  response.writeHead(302, { location });
  response.end();
};

/**
 * A seam that starts Playwright's Chromium with the renderer's launch options changed by
 * `change`, and keeps every browser it started. Production's step limits are kept.
 */
export const launchedVia = (change: (options: LaunchOptions) => LaunchOptions = (o) => o) => {
  const launched: Array<Browser> = [];
  const seam: RendererSeam = {
    launch: async (options) => {
      const browser = await chromium.launch(change(options));
      launched.push(browser);
      return browser;
    },
    contextMillis: 10_000,
    closeMillis: 5_000,
  };
  return { seam, launched };
};

/** The launch options with the resolver rule replaced by `rule` and the extra switches added. */
export const withRule =
  (rule: string | null, extra: ReadonlyArray<string> = []) =>
  (options: LaunchOptions): LaunchOptions => ({
    ...options,
    args: [
      ...(options.args ?? []).filter((arg) => !arg.startsWith('--host-resolver-rules=')),
      ...(rule === null ? [] : [`--host-resolver-rules=${rule}`]),
      ...extra,
    ],
  });
