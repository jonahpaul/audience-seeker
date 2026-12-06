// The live renderer at its edges: redirects, addresses written as numbers, the live resolver rule,
// peer-to-peer traffic, and the steps that need their own limits (docs/decisions/0013, "Part B:
// the browser"). Run with `vp run test:browser`; never part of `vp test run` or `vp run verify`.
//
// No test uses the network. Besides pages served from memory, these tests open listeners of their
// own on 127.0.0.1 only: a counting TCP and UDP socket that nothing may reach, and small http and
// https servers with a certificate made for the run. A test that needs a browser to reach such a
// server changes the renderer's launch options through its test seam, and says so.
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { type Browser, chromium, type Page } from 'playwright';

import { parsePageItems } from '../../src/adapters/page.js';
import { launchSettings } from '../../src/layers/browser-launch.js';
import type { RendererSeam } from '../../src/layers/renderer-live.js';
import {
  answerPage,
  answerRedirect,
  BASE,
  browsersSince,
  classOf,
  HOST,
  html,
  htmlOf,
  launchedVia,
  LIMITS,
  LIST,
  LIST_URL,
  logOf,
  loopbackListener,
  loopbackPlain,
  loopbackTls,
  MAPPING,
  page,
  redirect,
  renderOnce,
  runningBrowsers,
  script,
  site,
  until,
  withRenderer,
  withRule,
} from './browser-support.js';

const OTHER_HOST = 'bulletins.marrowby.example';

describe('0013 part B: a redirect of the main answer stays on the configured host', () => {
  it('a redirect to http, to another port or to another host is network; two same-host hops are read', async () => {
    // Redirect hops are not routed. Here they are let through to loopback servers, through the
    // test seam: the resolver rule maps the hop addresses to them, and certificate errors are
    // ignored. So each hop is answered, and only the renderer's check of the chain can refuse it.
    const tls = await loopbackTls((request, response) => {
      if (request.url === '/step') return answerRedirect(response, `https://${HOST}/final`);
      return answerPage(response, page({ body: LIST }));
    });
    const plain = await loopbackPlain((_, response) => answerPage(response, page({ body: LIST })));
    try {
      const { seam } = launchedVia(
        withRule(
          `MAP ${HOST}:443 127.0.0.1:${tls.port}, MAP ${HOST}:8443 127.0.0.1:${tls.port}, ` +
            `MAP ${OTHER_HOST}:443 127.0.0.1:${tls.port}, MAP ${HOST}:80 127.0.0.1:${plain.port}, ` +
            'MAP * ~NOTFOUND',
          ['--ignore-certificate-errors'],
        ),
      );
      const { serve } = site({
        '/to-http': redirect(`http://${HOST}/list`),
        '/to-port': redirect(`https://${HOST}:8443/list`),
        '/to-other': redirect(`https://${OTHER_HOST}/list`),
        '/two-hops': redirect(`https://${HOST}/step`),
      });
      const results = await withRenderer(
        { serve, limits: LIMITS },
        (render) =>
          Effect.forEach(['/to-http', '/to-port', '/to-other', '/two-hops'], (path) =>
            Effect.result(render(`${BASE}${path}`)),
          ),
        seam,
      );
      expect(results.map(classOf)).toEqual(['network', 'network', 'network', 'ok']);
      const last = results[3];
      if (last === undefined) throw new Error('no fourth result');
      expect(parsePageItems(htmlOf(last), MAPPING, LIST_URL)._tag).toBe('Success');
      // Control: every hop was answered.
      expect(plain.hits).toEqual([`${HOST} /list`]);
      expect(tls.hits).toEqual([
        `${HOST}:8443 /list`,
        `${OTHER_HOST} /list`,
        `${HOST} /step`,
        `${HOST} /final`,
      ]);
    } finally {
      await tls.close();
      await plain.close();
    }
  });

  it('a script redirected to another port never arrives; the page renders', async () => {
    const { asked, serve } = site({
      '/list': html(
        page({
          head: '<script src="/moved.js"></script>',
          script: `log(window.movedRan ? 'moved script ran' : 'moved script absent'); showList();`,
        }),
      ),
      '/moved.js': redirect(`https://${HOST}:8443/moved.js`),
    });
    const finished = htmlOf(await renderOnce(serve));
    expect(logOf(finished)).toEqual(['moved script absent']);
    // Only the configured host and port reached `serve`; the hop did not.
    expect(asked.map((url) => `${url.host}${url.pathname}`)).toEqual([
      `${HOST}/list`,
      `${HOST}/moved.js`,
    ]);
  });
});

describe('0013 part B: no address written as a number, and only the configured port in live mode', () => {
  it('in test mode nothing reaches a loopback listener: worker socket, fetch, preconnect, image', async () => {
    const listener = await loopbackListener();
    const at = `127.0.0.1:${listener.port}`;
    try {
      const { serve } = site({
        '/list': html(
          page({
            head: `<link rel="preconnect" href="http://${at}"><link rel="dns-prefetch" href="//${at}">`,
            body: `<img src="http://${at}/p.png">`,
            script: `
log('peer ' + typeof RTCPeerConnection);
const answer = fetch('http://${at}/data').then(() => log('fetch answered'), () => log('fetch failed'));
const worker = new Promise((done) => {
  const running = new Worker('/worker.js');
  running.onmessage = (event) => {
    log(event.data);
    if (event.data.startsWith('worker socket closed')) done();
  };
});
Promise.all([answer, worker]).then(showList);`,
          }),
        ),
        '/worker.js': script(`
const socket = new WebSocket('ws://${at}/live');
socket.onopen = () => postMessage('worker socket open');
socket.onclose = () => postMessage('worker socket closed');`),
      });
      const finished = htmlOf(await renderOnce(serve));
      expect([...logOf(finished)].sort()).toEqual(
        ['peer undefined', 'fetch failed', 'worker socket closed'].sort(),
      );
      // The scope has ended and the browser is closed: anything it sent has arrived by now.
      expect(listener.seen()).toEqual({ tcp: 0, udp: 0 });
    } finally {
      await listener.close();
    }
  });

  it('in live mode only the configured host and port resolve: redirect hops, sockets and numbers stop', async () => {
    // Live mode (no `serve`) on the loopback host `localhost`, which resolves on this machine
    // only; an invented host would be looked up through the system's resolver. The page comes
    // from a loopback https server. Through the test seam the launch options are production's,
    // with certificate errors ignored.
    const listener = await loopbackListener();
    const at = `127.0.0.1:${listener.port}`;
    const elsewhere = `localhost:${listener.port}`;
    const tls = await loopbackTls((request, response) => {
      switch (request.url) {
        case '/list':
          return answerPage(
            response,
            page({
              head:
                `<link rel="preconnect" href="https://${elsewhere}">` +
                '<script src="/to-port.js"></script><script src="/to-http.js"></script>',
              script: `
log(window.movedRan ? 'moved script ran' : 'moved script absent');
const answer = fetch('http://${at}/data').then(() => log('fetch answered'), () => log('fetch failed'));
const worker = new Promise((done) => {
  const running = new Worker('/worker.js');
  let closed = 0;
  running.onmessage = (event) => {
    log(event.data);
    if (event.data.includes('closed') && ++closed === 2) done();
  };
});
Promise.all([answer, worker]).then(showList);`,
            }),
          );
        case '/to-port.js':
          return answerRedirect(response, `https://${elsewhere}/moved.js`);
        case '/to-http.js':
          return answerRedirect(response, `http://${elsewhere}/moved.js`);
        case '/worker.js':
          response.writeHead(200, { 'content-type': 'text/javascript' });
          return response.end(`
const numbered = new WebSocket('ws://${at}/live');
numbered.onopen = () => postMessage('numbered socket open');
numbered.onclose = () => postMessage('numbered socket closed');
const named = new WebSocket('wss://${elsewhere}/live');
named.onopen = () => postMessage('named socket open');
named.onclose = () => postMessage('named socket closed');`);
        default:
          response.writeHead(404);
          return response.end();
      }
    });
    try {
      const { seam } = launchedVia((options) => ({
        ...options,
        args: [...(options.args ?? []), '--ignore-certificate-errors'],
      }));
      const before = runningBrowsers();
      const url = `https://localhost:${tls.port}/list`;
      const { finished, rules } = await withRenderer(
        { limits: LIMITS },
        (render) =>
          Effect.gen(function* () {
            const finished = yield* render(url);
            return { finished, rules: browsersSince(before).map((flags) => flags.rule) };
          }),
        seam,
      );
      // Nothing reached the listener: not the redirect hops, the sockets or the fetch.
      expect(listener.seen()).toEqual({ tcp: 0, udp: 0 });
      expect(parsePageItems(finished, MAPPING, url)._tag).toBe('Success');
      expect([...logOf(finished)].sort()).toEqual(
        [
          'moved script absent',
          'fetch failed',
          'numbered socket closed',
          'named socket closed',
        ].sort(),
      );
      // Control: the page asked for both redirected scripts.
      expect(tls.hits.map((hit) => hit.split(' ')[1])).toEqual(
        expect.arrayContaining(['/list', '/to-port.js', '/to-http.js', '/worker.js']),
      );
      expect(rules).toEqual([`MAP localhost:${tls.port} localhost:${tls.port}, MAP * ~NOTFOUND`]);
    } finally {
      await listener.close();
      await tls.close();
    }
  });

  it('with the launch settings, a peer connection sends no UDP; without the policy it does', async () => {
    // The renderer removes WebRTC from every frame and blocks new windows, so no page of it can
    // make a peer connection. This starts the browser directly with the renderer's launch
    // settings and without that removal, to show the last stop on its own.
    const listener = await loopbackListener();
    const at = `127.0.0.1:${listener.port}`;
    const settings = launchSettings(HOST, 443, 'served');
    if (settings === null) throw new Error('no launch settings');
    const peerPage = page({
      script: `
const peer = new RTCPeerConnection({
  iceServers: [
    { urls: 'stun:${at}' },
    { urls: 'turn:${at}?transport=tcp', username: 'wren', credential: 'invented' },
  ],
});
peer.createDataChannel('notes');
peer.onicegatheringstatechange = () => log('gathering ' + peer.iceGatheringState);
peer.createOffer().then((offer) => peer.setLocalDescription(offer));`,
    });
    const gather = async (
      args: ReadonlyArray<string>,
      done: (opened: Page) => Promise<boolean>,
    ) => {
      const browser = await chromium.launch({
        headless: true,
        args: [...args],
        ignoreDefaultArgs: [...settings.ignoreDefaultArgs],
        chromiumSandbox: settings.chromiumSandbox,
      });
      try {
        const context = await browser.newContext();
        await context.route(
          () => true,
          (route) =>
            route.request().url() === LIST_URL
              ? route.fulfill({ status: 200, contentType: 'text/html', body: peerPage })
              : route.abort('aborted'),
        );
        const opened = await context.newPage();
        await opened.goto(LIST_URL, { waitUntil: 'commit' });
        return await done(opened);
      } finally {
        await browser.close();
      }
    };
    try {
      // With the settings: gathering completes and nothing arrives.
      // With the settings: wait until gathering is complete, or until something arrives.
      const gathered = await gather(settings.args, async (opened) => {
        const complete = async () =>
          (await opened.content()).includes('<p class="log">gathering complete</p>');
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline && listener.seen().udp === 0 && !(await complete())) {
          await opened.waitForTimeout(50);
        }
        return complete();
      });
      // Nothing reached the listener; the browser has closed, so nothing more can.
      expect(listener.seen()).toEqual({ tcp: 0, udp: 0 });
      expect(gathered).toBe(true);
      // Control: the same page with the policy left out sends UDP to the listener.
      const policy = '--force-webrtc-ip-handling-policy=disable_non_proxied_udp';
      const reached = await gather(
        settings.args.filter((arg) => arg !== policy),
        () => Effect.runPromise(until(() => listener.seen().udp > 0, 15_000)),
      );
      expect(reached).toBe(true);
    } finally {
      await listener.close();
    }
  });
});

/** A browser stand-in for the steps that cannot be interrupted. */
const standIn = (steps: {
  readonly newContext: () => Promise<unknown>;
  readonly close: () => Promise<void>;
}) => {
  const calls = { newContext: 0, close: 0 };
  const browser = {
    newContext: () => {
      calls.newContext += 1;
      return steps.newContext();
    },
    close: () => {
      calls.close += 1;
      return steps.close();
    },
    on: () => browser,
  };
  return { browser: browser as unknown as Browser, calls };
};

/** A seam that hands out stand-ins from `make`, with short step limits. */
const standInSeam = (make: () => Browser) => {
  const counts = { launches: 0 };
  const seam: RendererSeam = {
    launch: async () => {
      counts.launches += 1;
      return make();
    },
    contextMillis: 200,
    closeMillis: 200,
  };
  return { seam, counts };
};

const never = <A>(): Promise<A> => new Promise<A>(() => undefined);
const SHORT = { waitForMillis: 1_000, totalMillis: 1_500, maxChars: 200_000 };

describe('0013 part B: every step has a limit', () => {
  it('a context that is not created in time is timeout; the browser is dropped and closed', async () => {
    const made: Array<ReturnType<typeof standIn>> = [];
    const { seam, counts } = standInSeam(() => {
      const one = standIn({ newContext: never, close: async () => undefined });
      made.push(one);
      return one.browser;
    });
    const results = await withRenderer(
      { serve: () => null, limits: SHORT },
      (render) =>
        Effect.gen(function* () {
          const first = yield* Effect.result(render(LIST_URL));
          const second = yield* Effect.result(render(LIST_URL));
          return [classOf(first), classOf(second)];
        }),
      seam,
    );
    expect(results).toEqual(['timeout', 'timeout']);
    // Each render started a new browser, as the one before had been dropped and closed.
    expect(counts.launches).toBe(2);
    expect(made.map((one) => one.calls)).toEqual([
      { newContext: 1, close: 1 },
      { newContext: 1, close: 1 },
    ]);
  });

  it('a context that does not close in time is timeout; the browser is dropped and closed', async () => {
    const context = {
      addInitScript: never,
      close: never,
    };
    const made: Array<ReturnType<typeof standIn>> = [];
    const { seam, counts } = standInSeam(() => {
      const one = standIn({ newContext: async () => context, close: async () => undefined });
      made.push(one);
      return one.browser;
    });
    const results = await withRenderer(
      { serve: () => null, limits: SHORT },
      (render) =>
        Effect.gen(function* () {
          const first = yield* Effect.result(render(LIST_URL));
          const second = yield* Effect.result(render(LIST_URL));
          return [classOf(first), classOf(second)];
        }),
      seam,
    );
    expect(results).toEqual(['timeout', 'timeout']);
    expect(counts.launches).toBe(2);
    expect(made.map((one) => one.calls.close)).toEqual([1, 1]);
  });

  it('the end of the scope returns in time when a browser does not close', async () => {
    const { seam } = standInSeam(
      () =>
        standIn({ newContext: () => Promise.reject(new Error('refused')), close: never }).browser,
    );
    const scope = withRenderer(
      { serve: () => null, limits: SHORT },
      (render) => Effect.result(render(LIST_URL)).pipe(Effect.map(classOf)),
      seam,
    );
    const outcome = await Promise.race([
      scope,
      new Promise<string>((resolve) => setTimeout(() => resolve('scope still open'), 10_000)),
    ]);
    expect(outcome).toBe('internal');
  });

  it('a render after the scope has ended is internal and starts no browser', async () => {
    const { seam, counts } = standInSeam(
      () => standIn({ newContext: never, close: async () => undefined }).browser,
    );
    const render = await withRenderer(
      { serve: () => null, limits: SHORT },
      (render) => Effect.succeed(render),
      seam,
    );
    const late = await Effect.runPromise(Effect.result(render(LIST_URL)));
    expect(classOf(late)).toBe('internal');
    expect(counts.launches).toBe(0);
  });

  it('a browser that has gone is replaced by the next render', async () => {
    const { seam, launched } = launchedVia();
    const { serve } = site({ '/list': html(page({ body: LIST })) });
    const results = await withRenderer(
      { serve, limits: LIMITS },
      (render) =>
        Effect.gen(function* () {
          const first = yield* Effect.result(render(LIST_URL));
          const gone = launched[0];
          if (gone !== undefined) yield* Effect.promise(() => gone.close());
          const second = yield* Effect.result(render(LIST_URL));
          return [first, second].map(classOf);
        }),
      seam,
    );
    expect(results).toEqual(['ok', 'ok']);
    expect(launched).toHaveLength(2);
    expect(launched.map((browser) => browser.isConnected())).toEqual([false, false]);
  });
});
