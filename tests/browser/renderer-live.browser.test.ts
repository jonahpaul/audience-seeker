// The live renderer with the real headless browser: docs/decisions/0013, rules 1 to 4, acceptance
// criterion 5 and "Part B: the browser". Run with `vp run test:browser`; never part of
// `vp test run` or `vp run verify`.
//
// No test uses the network. Every page is an invented https address under .example, answered
// from memory through the renderer's `serve` option, which also records every address it was
// asked for; what it does not answer is aborted. In this mode the renderer starts the browser
// with no host name resolving, so even a request that escaped the routing could not leave.
//
// The pages record what happened to them in their own markup (`<p>` lines inside `#log`), so a
// test reads the outcome from the finished HTML the renderer returns. A page shows its list only
// once every event it waits for has happened, so the render's wait_for is the synchronisation.
// Real time is used: a timed render runs after the browser is up, and its bounds are generous.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Exit, Fiber, Result } from 'effect';

import { parsePageItems } from '../../src/adapters/page.js';
import type { Served } from '../../src/layers/renderer-live.js';
import {
  BASE,
  browsers,
  browsersSince,
  classOf,
  expectedFlags,
  flagsOf,
  HOST,
  html,
  htmlOf,
  launchedVia,
  LIMITS,
  LIST,
  LIST_URL,
  logOf,
  MAPPING,
  NOTHING_RESOLVES,
  page,
  type Render,
  renderOnce,
  runningBrowsers,
  script,
  site,
  until,
  withRenderer,
} from './browser-support.js';

/** Renders a page of HOST first, so that the browser is up before a render is timed. */
const warmUp = (render: Render) => render(`${BASE}/ready`);
const READY = html(page({ body: LIST }));

describe('0013 part B: the live renderer reads a finished page', () => {
  it('reads in full a list that an inline script builds after the load event', async () => {
    const titles = Array.from({ length: 40 }, (_, i) => `Harbour notice ${i + 1}`);
    const shell = page({
      script: `
window.addEventListener('load', () => setTimeout(() => {
  const table = document.createElement('table');
  table.className = 'list';
  const body = document.createElement('tbody');
  ${JSON.stringify(titles)}.forEach((title, i) => {
    const row = document.createElement('tr');
    row.className = 'entry';
    const cell = document.createElement('td');
    cell.className = 'title';
    cell.textContent = title;
    const link = document.createElement('a');
    link.href = '/notice/' + (i + 1);
    link.textContent = 'Details';
    const linkCell = document.createElement('td');
    linkCell.appendChild(link);
    row.append(cell, linkCell);
    body.appendChild(row);
  });
  table.appendChild(body);
  document.body.appendChild(table);
  log('agent ' + (navigator.userAgent.includes('HeadlessChrome') ? 'headless' : 'other'));
}, 200));`,
    });
    // The shell sent over the wire holds no entry: only the script builds them.
    expect(shell).not.toContain('class="entry"');
    const { serve } = site({ '/list': html(shell) });

    const finished = htmlOf(await renderOnce(serve));
    const parsed = parsePageItems(finished, MAPPING, LIST_URL);
    if (Result.isFailure(parsed)) throw new Error('the finished page did not parse');
    expect(parsed.success.map((item) => item.title)).toEqual(titles);
    expect(parsed.success.map((item) => item.url)).toEqual(
      titles.map((_, i) => `${BASE}/notice/${i + 1}`),
    );
    // The browser's own name is not changed: the page can see that it is automated.
    expect(logOf(finished)).toContain('agent headless');
  });

  it('gives the page no permission and no service worker', async () => {
    const { asked, serve } = site({
      '/list': html(
        page({
          script: `
(async () => {
  const geo = await navigator.permissions.query({ name: 'geolocation' });
  log('geolocation ' + geo.state);
  const notes = await navigator.permissions.query({ name: 'notifications' });
  log('notifications ' + notes.state);
  try {
    await navigator.serviceWorker.register('/worker.js');
  } catch {
    // A refusal is as good as a registration that does nothing.
  }
  log('workers ' + (await navigator.serviceWorker.getRegistrations()).length);
  showList();
})();`,
        }),
      ),
      '/worker.js': script('self.addEventListener("fetch", () => undefined);'),
    });
    const log = logOf(htmlOf(await renderOnce(serve)));
    expect(log).toHaveLength(3);
    expect(log.filter((line) => line.endsWith(' granted'))).toEqual([]);
    // Playwright's block turns registration into a no-op: no worker exists and none is fetched.
    expect(log).toContain('workers 0');
    expect(asked.map((url) => url.pathname)).toEqual(['/list']);
  });
});

describe('0013 rule 1: only https, only the configured host', () => {
  it('blocks a script, image, frame, fetch, beacon and web socket of another host; the page still renders', async () => {
    const { asked, serve } = site({
      '/list': html(
        page({
          head:
            '<script src="https://cdn.otherplace.example/lib.js"></script>' +
            `<script src="http://${HOST}/plain.js"></script>`,
          body: '<iframe src="https://frames.otherplace.example/embed"></iframe>',
          script: `
log(window.thirdPartyRan ? 'third-party script ran' : 'third-party script absent');
log(window.plainRan ? 'plain script ran' : 'plain script absent');
navigator.sendBeacon('https://beacon.otherplace.example/hit', 'x');
const image = new Promise((done) => {
  const element = new Image();
  element.onload = () => done(log('image loaded'));
  element.onerror = () => done(log('image blocked'));
  element.src = 'https://images.otherplace.example/p.png';
});
const socket = new Promise((done) => {
  const opened = new WebSocket('wss://socket.otherplace.example/live');
  opened.onopen = () => log('socket open');
  opened.onclose = (event) => done(log('socket closed ' + event.code));
});
const plainSocket = new Promise((done) => {
  try {
    const opened = new WebSocket('ws://${HOST}/live');
    opened.onopen = () => log('plain socket open');
    opened.onclose = (event) => done(log('plain socket closed ' + event.code));
  } catch {
    done(log('plain socket refused'));
  }
});
const answer = fetch('https://api.otherplace.example/data').then(
  () => log('fetch answered'),
  () => log('fetch blocked'),
);
Promise.all([image, socket, plainSocket, answer]).then(showList);`,
        }),
      ),
      '/plain.js': script('window.plainRan = true;'),
    });

    const finished = htmlOf(await renderOnce(serve));
    // Every event the page waited for happened before it showed the list; the order may vary.
    expect([...logOf(finished)].sort()).toEqual(
      [
        'third-party script absent',
        'plain script absent',
        'image blocked',
        'fetch blocked',
        'socket closed 1008',
        'plain socket closed 1008',
      ].sort(),
    );
    // The page still rendered and was read.
    expect(parsePageItems(finished, MAPPING, LIST_URL)._tag).toBe('Success');
    // Nothing but https on the configured host ever reached the point of being answered.
    expect(asked.length).toBeGreaterThan(0);
    for (const url of asked) {
      expect(url.protocol).toBe('https:');
      expect(url.host).toBe(HOST);
    }
  });

  it('blocks a script on another port of the configured host; the page still renders', async () => {
    const { asked, serve } = site({
      '/list': html(
        page({
          head:
            `<script src="https://${HOST}:8443/other-port.js"></script>` +
            '<script src="/same-port.js"></script>',
          script: `
log(window.otherPortRan ? 'other port ran' : 'other port absent');
log(window.samePortRan ? 'same port ran' : 'same port absent');
showList();`,
        }),
      ),
      '/same-port.js': script('window.samePortRan = true;'),
      '/other-port.js': script('window.otherPortRan = true;'),
    });
    const finished = htmlOf(await renderOnce(serve));
    // Control: a script of the configured host and port runs.
    expect(logOf(finished)).toEqual(['other port absent', 'same port ran']);
    expect(asked.map((url) => url.host)).toEqual([HOST, HOST]);
  });

  it('refuses an address that is not https before the browser starts', async () => {
    const { asked, serve } = site({ '/list': html(page({ body: LIST })) });
    const before = browsers();
    const results = await withRenderer({ serve, limits: LIMITS }, (render) =>
      Effect.gen(function* () {
        const out: Array<string> = [];
        for (const url of [
          `http://${HOST}/list`,
          `ftp://${HOST}/list`,
          `https://reader:secret@${HOST}/list`,
          'not an address',
        ]) {
          out.push(classOf(yield* Effect.result(render(url))));
          out.push(`browsers ${browsers() - before}`);
        }
        return out;
      }),
    );
    expect(results).toEqual([
      'internal',
      'browsers 0',
      'internal',
      'browsers 0',
      'internal',
      'browsers 0',
      'internal',
      'browsers 0',
    ]);
    expect(asked).toEqual([]);
  });

  it('does not follow a meta refresh to another host', async () => {
    const { asked, serve } = site({
      '/list': html(
        page({
          head: '<meta http-equiv="refresh" content="0; url=https://away.otherplace.example/">',
          script: 'setTimeout(showList, 500);',
        }),
      ),
    });
    const finished = htmlOf(await renderOnce(serve));
    expect(finished).toContain('Brackenford notices');
    expect(parsePageItems(finished, MAPPING, LIST_URL)._tag).toBe('Success');
    expect(asked.every((url) => url.host === HOST)).toBe(true);
  });
});

describe('0013 rules 2 and 3: failures and limits', () => {
  it('a main answer of 404 or 500 is network, even when it holds the list', async () => {
    for (const status of [404, 500]) {
      const { serve } = site({ '/list': html(page({ body: LIST }), status) });
      expect(classOf(await renderOnce(serve))).toBe('network');
    }
    // Control: the same page with 200 is read.
    const { serve } = site({ '/list': html(page({ body: LIST })) });
    expect(classOf(await renderOnce(serve))).toBe('ok');
  });

  it('an address the site does not answer is network', async () => {
    const { serve } = site({});
    expect(classOf(await renderOnce(serve))).toBe('network');
  });

  it('a wait_for that never appears is timeout, at the wait_for limit', async () => {
    const { serve } = site({
      '/ready': READY,
      '/list': html(page({ body: '<p>Nothing listed yet.</p>' })),
    });
    const limits = { waitForMillis: 500, totalMillis: 20_000, maxChars: 200_000 };
    const { result, elapsed } = await withRenderer({ serve, limits }, (render) =>
      Effect.gen(function* () {
        yield* warmUp(render);
        const started = performance.now();
        const result = yield* Effect.result(render(LIST_URL));
        return { result, elapsed: performance.now() - started };
      }),
    );
    expect(classOf(result)).toBe('timeout');
    // It waited the wait_for limit, and ended long before the whole limit.
    expect(elapsed).toBeGreaterThanOrEqual(limits.waitForMillis);
    expect(elapsed).toBeLessThan(limits.totalMillis);
  });

  it('a render over the whole limit is timeout', async () => {
    // The page blocks its own main thread, so not even the wait can finish.
    const { serve } = site({
      '/ready': READY,
      '/list': html(page({ script: 'setTimeout(() => { for (;;) {} }, 0);' })),
    });
    const limits = { waitForMillis: 20_000, totalMillis: 3_000, maxChars: 200_000 };
    const { result, elapsed } = await withRenderer({ serve, limits }, (render) =>
      Effect.gen(function* () {
        yield* warmUp(render);
        const started = performance.now();
        const result = yield* Effect.result(render(LIST_URL));
        return { result, elapsed: performance.now() - started };
      }),
    );
    expect(classOf(result)).toBe('timeout');
    // It ended at the whole limit, long before the wait_for limit.
    expect(elapsed).toBeGreaterThanOrEqual(limits.totalMillis);
    expect(elapsed).toBeLessThan(limits.waitForMillis);
  });

  it('a finished page longer than the size limit is too_large', async () => {
    const limits = { waitForMillis: 5_000, totalMillis: 15_000, maxChars: 20_000 };
    const big = page({ body: `${LIST}<p>${'x'.repeat(30_000)}</p>` });
    const small = page({ body: `${LIST}<p>${'x'.repeat(10_000)}</p>` });
    expect(classOf(await renderOnce(site({ '/list': html(big) }).serve, LIST_URL, limits))).toBe(
      'too_large',
    );
    const read = await renderOnce(site({ '/list': html(small) }).serve, LIST_URL, limits);
    expect(classOf(read)).toBe('ok');
    expect(htmlOf(read).length).toBeLessThanOrEqual(limits.maxChars);
  });

  it('a page that reports itself longer than the limit is too_large without being read', async () => {
    // The length is asked for first, in the page; a page over the limit is never copied out.
    const limits = { waitForMillis: 5_000, totalMillis: 15_000, maxChars: 20_000 };
    const claimsLong = page({
      body: LIST,
      script: `Object.defineProperty(document.documentElement, 'outerHTML', { get: () => 'x'.repeat(30000) });`,
    });
    const read = await renderOnce(site({ '/list': html(claimsLong) }).serve, LIST_URL, limits);
    expect(classOf(read)).toBe('too_large');
  });

  it('a page that reports itself shorter than it is is still too_large', async () => {
    const limits = { waitForMillis: 5_000, totalMillis: 15_000, maxChars: 20_000 };
    const claimsShort = page({
      body: `${LIST}<p>${'x'.repeat(30_000)}</p>`,
      script: `Object.defineProperty(document.documentElement, 'outerHTML', { get: () => 'short' });`,
    });
    const read = await renderOnce(site({ '/list': html(claimsShort) }).serve, LIST_URL, limits);
    expect(classOf(read)).toBe('too_large');
  });

  it('reads a page that never stops loading once wait_for is attached', async () => {
    // Each image starts the next as it finishes, so the load event never fires.
    const { serve } = site({
      '/list': html(
        page({
          body: LIST,
          script: `
window.addEventListener('load', () => log('loaded'));
let n = 0;
const next = () => {
  const image = new Image();
  image.onload = image.onerror = next;
  image.src = '/pixel?' + n++;
  document.body.appendChild(image);
};
next();`,
        }),
      ),
      '/pixel': {
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      },
    });
    const finished = htmlOf(await renderOnce(serve));
    expect(logOf(finished)).not.toContain('loaded');
    expect(parsePageItems(finished, MAPPING, LIST_URL)._tag).toBe('Success');
  });
});

describe('0013 rule 4: nothing persists and nothing is answered', () => {
  it('carries no cookie or storage from one render to the next, and fetches files again', async () => {
    let appRequests = 0;
    const { serve } = site({
      '/first': html(
        page({
          head: '<script src="/app.js"></script>',
          script: `
document.cookie = 'visitor=moth; Secure; Path=/; Max-Age=86400';
localStorage.setItem('seen', 'yes');
sessionStorage.setItem('tab', 'yes');
log('cookie ' + document.cookie);
log('storage ' + localStorage.getItem('seen'));
showList();`,
        }),
      ),
      '/second': html(
        page({
          head: '<script src="/app.js"></script>',
          script: `
log('cookie ' + document.cookie);
log('storage ' + localStorage.getItem('seen'));
log('session ' + sessionStorage.getItem('tab'));
showList();`,
        }),
      ),
      '/app.js': () => {
        appRequests += 1;
        return script('window.app = 1;');
      },
    });
    const [first, second] = await withRenderer({ serve, limits: LIMITS }, (render) =>
      Effect.all([render(`${BASE}/first`), render(`${BASE}/second`)]),
    );
    // Control: the first page did store them.
    expect(logOf(first)).toEqual(['cookie visitor=moth', 'storage yes']);
    expect(logOf(second)).toEqual(['cookie ', 'storage null', 'session null']);
    // Each render fetched the script itself. (Routing turns the browser's HTTP cache off, so this
    // holds with a shared context too; the cookie and storage lines are what tell contexts apart.)
    expect(appRequests).toBe(2);
  });

  it('dismisses a dialog on load: confirm is false, prompt is null', async () => {
    const { serve } = site({
      '/list': html(
        page({
          script: `
alert('Welcome');
log('confirm ' + confirm('Continue?'));
log('prompt ' + prompt('Your name?', 'Wren'));
showList();`,
        }),
      ),
    });
    const log = logOf(htmlOf(await renderOnce(serve)));
    expect(log).toEqual(['confirm false', 'prompt null']);
  });

  it('a download the page starts by itself does not stop the render', async () => {
    // A link to an answer the browser cannot show: following it starts a download. Whether the
    // file would be saved cannot be seen here: the browser's download manager fetches the file
    // again by itself, outside the routing, and in test mode no host name resolves, so that fetch
    // fails whether downloads are on or off. (A link with the `download` attribute is fetched by
    // the download manager directly; the browser honours that attribute only on the page's own
    // origin, so such a fetch can only go to the configured host.)
    const { asked, serve } = site({
      '/list': html(
        page({
          body: '<a id="file" href="/notices.bin">All notices</a>',
          script: `
document.getElementById('file').click();
setTimeout(showList, 500);`,
        }),
      ),
      '/notices.bin': { status: 200, contentType: 'application/octet-stream', body: 'a,b\n1,2\n' },
    });
    const finished = htmlOf(await renderOnce(serve));
    expect(parsePageItems(finished, MAPPING, LIST_URL)._tag).toBe('Success');
    // Control: the page did start the download.
    expect(asked.map((url) => url.pathname)).toContain('/notices.bin');
  });

  it('the page cannot open a window', async () => {
    const { asked, serve } = site({
      '/list': html(
        page({
          body: '<a id="away" href="/popup" target="_blank">More</a>',
          script: `
const blank = window.open('');
log('open blank ' + (blank === null ? 'null' : typeof blank));
if (blank !== null) log('blank window peer ' + typeof blank.RTCPeerConnection);
const other = window.open('/popup');
log('open address ' + (other === null ? 'null' : typeof other));
document.getElementById('away').click();
log('link followed');
showList();`,
        }),
      ),
      '/popup': html(page({ body: LIST })),
    });
    const finished = htmlOf(await renderOnce(serve));
    expect(logOf(finished)).toEqual(['open blank null', 'open address null', 'link followed']);
    // No window asked for its address.
    expect(asked.map((url) => url.pathname)).toEqual(['/list']);
  });
});

describe('0013 part B: one browser per scope, a context per render', () => {
  it('starts the browser on the first render, shares it, and closes it with the scope', async () => {
    const { serve } = site({ '/list': html(page({ body: LIST })) });
    const before = browsers();
    const counts = await withRenderer({ serve, limits: LIMITS }, (render) =>
      Effect.gen(function* () {
        const atStart = browsers() - before;
        yield* render(LIST_URL);
        const afterOne = browsers() - before;
        yield* render(LIST_URL);
        const afterTwo = browsers() - before;
        return [atStart, afterOne, afterTwo];
      }),
    );
    expect(counts).toEqual([0, 1, 1]);
    expect(browsers()).toBe(before);
  });

  it('closes the context when the render is interrupted; the browser goes on', async () => {
    const { seam, launched } = launchedVia();
    let ticks = 0;
    const { serve } = site({
      '/list': html(page({ script: 'setInterval(() => fetch("/tick"), 20);' })),
      '/tick': () => {
        ticks += 1;
        return { status: 204, contentType: 'text/plain', body: '' };
      },
      '/after': html(page({ body: LIST })),
    });
    const limits = { waitForMillis: 30_000, totalMillis: 40_000, maxChars: 200_000 };
    const outcome = await withRenderer(
      { serve, limits },
      (render) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(render(LIST_URL));
          // The page is running once it has asked for a few ticks.
          const running = yield* until(() => ticks >= 3, 30_000);
          const contextsWhileRunning = launched[0]?.contexts().length;
          yield* Fiber.interrupt(fiber);
          const exit = yield* Effect.exit(Fiber.join(fiber));
          // The interruption has finished: the context is gone.
          const contextsAfter = launched[0]?.contexts().length;
          const atInterrupt = ticks;
          const next = yield* Effect.result(render(`${BASE}/after`));
          return { running, contextsWhileRunning, contextsAfter, exit, atInterrupt, next };
        }),
      seam,
    );
    expect(outcome.running).toBe(true);
    expect(outcome.contextsWhileRunning).toBe(1);
    expect(Exit.hasInterrupts(outcome.exit)).toBe(true);
    expect(outcome.contextsAfter).toBe(0);
    // The next render works in the same browser, and the interrupted page asked for nothing more.
    expect(classOf(outcome.next)).toBe('ok');
    expect(launched).toHaveLength(1);
    expect(ticks).toBe(outcome.atInterrupt);
  });
});

describe('0013 part B: no other host, below the page as well', () => {
  const OTHER_HOST = 'bulletins.marrowby.example';

  /** A serve for HOST and OTHER_HOST, each answering `/list` with the list. */
  const twoSites = () => {
    const asked: Array<string> = [];
    const serve = (url: URL): Served | null => {
      asked.push(url.host);
      if ((url.host === HOST || url.host === OTHER_HOST) && url.pathname === '/list') {
        return html(page({ body: LIST }));
      }
      return null;
    };
    return { asked, serve };
  };

  it('in test mode every browser starts with nothing resolving, no new windows, no UDP, its sandbox on', async () => {
    const { serve } = twoSites();
    const before = runningBrowsers();
    const flags = await withRenderer({ serve, limits: LIMITS }, (render) =>
      Effect.gen(function* () {
        yield* render(LIST_URL);
        yield* render(`https://${OTHER_HOST}/list`);
        return browsersSince(before).map(flagsOf);
      }),
    );
    expect(flags).toEqual([expectedFlags(NOTHING_RESOLVES), expectedFlags(NOTHING_RESOLVES)]);
  });

  it('a page with a preconnect and a DNS prefetch to another host renders; nothing resolves', async () => {
    const { asked, serve } = site({
      '/list': html(
        page({
          head:
            '<link rel="preconnect" href="https://fonts.otherplace.example">' +
            '<link rel="dns-prefetch" href="//cdn.otherplace.example">' +
            '<link rel="prefetch" href="https://next.otherplace.example/page">',
          script: 'showList();',
        }),
      ),
    });
    const before = runningBrowsers();
    const { finished, rules } = await withRenderer({ serve, limits: LIMITS }, (render) =>
      Effect.gen(function* () {
        const finished = yield* render(LIST_URL);
        return { finished, rules: browsersSince(before).map((flags) => flags.rule) };
      }),
    );
    expect(parsePageItems(finished, MAPPING, LIST_URL)._tag).toBe('Success');
    // A preconnect and a prefetch of a name go around the routing: the browser resolves no name.
    expect(rules).toEqual([NOTHING_RESOLVES]);
    expect(asked.every((url) => url.host === HOST)).toBe(true);
  });

  it('a web socket that a worker opens to another host never opens; the page renders', async () => {
    const { asked, serve } = site({
      '/list': html(
        page({
          script: `
const worker = new Worker('/worker.js');
worker.onmessage = (event) => {
  log(event.data);
  if (event.data.startsWith('worker socket closed')) showList();
};`,
        }),
      ),
      '/worker.js': script(`
postMessage('worker started');
const socket = new WebSocket('wss://socket.otherplace.example/live');
socket.onopen = () => postMessage('worker socket open');
socket.onclose = () => postMessage('worker socket closed');`),
    });
    const before = runningBrowsers();
    const { finished, rules } = await withRenderer({ serve, limits: LIMITS }, (render) =>
      Effect.gen(function* () {
        const finished = yield* render(LIST_URL);
        return { finished, rules: browsersSince(before).map((flags) => flags.rule) };
      }),
    );
    const log = logOf(finished);
    // Control: the worker ran.
    expect(log).toContain('worker started');
    expect(log).toContain('worker socket closed');
    expect(log).not.toContain('worker socket open');
    // A worker's web socket goes around the routing: the browser resolves no name.
    expect(rules).toEqual([NOTHING_RESOLVES]);
    expect(asked.map((url) => url.pathname)).toEqual(['/list', '/worker.js']);
  });

  it('a page and every frame in it find no WebRTC interface', async () => {
    const report = `log(where + ' ' + [typeof RTCPeerConnection, typeof webkitRTCPeerConnection, typeof RTCDataChannel, typeof RTCSessionDescription].join(' ') + ' ' + Object.getOwnPropertyNames(window).filter((name) => /RTC/.test(name)).length);`;
    const { serve } = site({
      '/list': html(
        page({
          script: `
const where = 'page';
${report}
try {
  new RTCPeerConnection({ iceServers: [{ urls: 'stun:203.0.113.9:3478' }] });
  log('peer connection made');
} catch {
  log('peer connection refused');
}
const blank = document.createElement('iframe');
document.body.appendChild(blank);
log('blank frame ' + typeof blank.contentWindow.RTCPeerConnection);
const frame = document.createElement('iframe');
frame.src = '/frame';
frame.onload = () => setTimeout(showList, 100);
document.body.appendChild(frame);`,
        }),
      ),
      '/frame': html(
        `<!DOCTYPE html><html><body><script>
const where = 'frame';
const log = (line) => {
  const p = parent.document.createElement('p');
  p.className = 'log';
  p.textContent = line;
  parent.document.getElementById('log').appendChild(p);
};
${report}
</script></body></html>`,
      ),
    });
    const log = logOf(htmlOf(await renderOnce(serve)));
    expect(log).toEqual([
      'page undefined undefined undefined undefined 0',
      'peer connection refused',
      'blank frame undefined',
      'frame undefined undefined undefined undefined 0',
    ]);
  });

  it('refuses a configured host that is not a plain host name before a browser starts', async () => {
    const { asked, serve } = twoSites();
    const before = browsers();
    const results = await withRenderer({ serve, limits: LIMITS }, (render) =>
      Effect.gen(function* () {
        const out: Array<string> = [];
        // The URL parser lets each of these through as a host name.
        for (const url of [
          'https://a%2Cb.example/list',
          'https://a*b.example/list',
          'https://a_b.example/list',
          'https://[::1]/list',
        ]) {
          out.push(`${classOf(yield* Effect.result(render(url)))} ${browsers() - before}`);
        }
        return out;
      }),
    );
    expect(results).toEqual(['internal 0', 'internal 0', 'internal 0', 'internal 0']);
    expect(asked).toEqual([]);
  });

  it('two hosts get two browsers in one scope; a repeat of the first reuses its browser', async () => {
    const { serve } = twoSites();
    const before = browsers();
    const counts = await withRenderer({ serve, limits: LIMITS }, (render) =>
      Effect.gen(function* () {
        const out: Array<number> = [];
        for (const url of [LIST_URL, `https://${OTHER_HOST}/list`, LIST_URL]) {
          yield* render(url);
          out.push(browsers() - before);
        }
        return out;
      }),
    );
    expect(counts).toEqual([1, 2, 2]);
    expect(browsers()).toBe(before);
  });
});
