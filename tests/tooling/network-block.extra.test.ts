// The outbound-network block, beyond tests/tooling/network-block.test.ts (spec §4.4;
// docs/decisions/0006, "The block"): the `ClientRequest` constructor of node:http, used directly,
// through a named import, through a subclass or through Reflect.construct, and `connect` of
// node:http2, are refused with the block's message. Every request goes to a closed loopback
// port, so that without the block it fails with a different message and nothing leaves the
// machine.
import http, { ClientRequest } from 'node:http';
import http2, { connect as http2Connect } from 'node:http2';

import { describe, expect, it } from '@effect/vitest';

const BLOCKED = 'outbound network access is blocked in tests';
const LOOPBACK = 'http://127.0.0.1:9/feed.xml';
const LOOPBACK_ORIGIN = 'http://127.0.0.1:9';
const LOOPBACK_TLS_ORIGIN = 'https://127.0.0.1:9';

/** The error a request ends with, whether it is thrown at once or emitted later. */
const requestOutcome = (start: () => http.ClientRequest): Promise<unknown> =>
  new Promise((resolve) => {
    try {
      const request = start();
      request.on('error', (error) => {
        resolve(error);
      });
      request.on('response', (response) => {
        response.resume();
        resolve('a response arrived');
      });
      request.end();
    } catch (error) {
      resolve(error);
    }
  });

/** The error an HTTP/2 session ends with, whether it is thrown at once or emitted later. */
const sessionOutcome = (start: () => http2.ClientHttp2Session): Promise<unknown> =>
  new Promise((resolve) => {
    try {
      const session = start();
      session.on('error', (error) => {
        session.destroy();
        resolve(error);
      });
      session.on('connect', () => {
        session.close();
        resolve('a connection was made');
      });
    } catch (error) {
      resolve(error);
    }
  });

const expectBlocked = (outcome: unknown): void => {
  expect(outcome).toBeInstanceOf(Error);
  expect(outcome instanceof Error ? outcome.message : String(outcome)).toBe(BLOCKED);
};

describe('the ClientRequest constructor of node:http is refused', () => {
  it('constructed from the module, it fails with the block message', async () => {
    expectBlocked(await requestOutcome(() => new http.ClientRequest(LOOPBACK)));
    expectBlocked(
      await requestOutcome(
        () => new http.ClientRequest({ host: '127.0.0.1', port: 9, path: '/feed.xml' }),
      ),
    );
    // The replacement keeps the prototype, so instanceof checks elsewhere still work.
    const bare: unknown = Object.create(http.ClientRequest.prototype);
    expect(bare instanceof http.ClientRequest).toBe(true);
  });

  it('constructed through a named import, it fails with the block message', async () => {
    expectBlocked(await requestOutcome(() => new ClientRequest(LOOPBACK)));
  });

  it('constructed through a subclass or Reflect.construct, it fails too', async () => {
    class Subclass extends http.ClientRequest {}
    expectBlocked(await requestOutcome(() => new Subclass(LOOPBACK)));
    const constructed = (): http.ClientRequest =>
      Reflect.construct(http.ClientRequest, [LOOPBACK]) as http.ClientRequest;
    expectBlocked(await requestOutcome(constructed));
  });
});

describe('connect of node:http2 is refused', () => {
  it('from the module and through a named import, for http and https', async () => {
    expectBlocked(await sessionOutcome(() => http2.connect(LOOPBACK_ORIGIN)));
    expectBlocked(await sessionOutcome(() => http2Connect(LOOPBACK_ORIGIN)));
    expectBlocked(await sessionOutcome(() => http2.connect(LOOPBACK_TLS_ORIGIN)));
  });
});
