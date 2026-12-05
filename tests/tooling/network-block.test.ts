// The outbound-network block (spec §4.4; docs/decisions/0006, "The block", the second half of
// acceptance criterion 13). The setup file tests/support/block-network.ts, registered in the
// test configuration, must make every real request fail with one fixed message. The first
// requests go to a closed loopback port, so that without the block they fail on the assertion
// (connection refused, a different message) and nothing leaves the machine. Only once the
// loopback request is shown to be blocked does a test try an invented .example address.
import http, { get as httpGet, request as httpRequest } from 'node:http';
import https, { get as httpsGet } from 'node:https';

import { describe, expect, it } from '@effect/vitest';

const BLOCKED = 'outbound network access is blocked in tests';
const LOOPBACK = 'http://127.0.0.1:9/feed.xml';
const LOOPBACK_TLS = 'https://127.0.0.1:9/feed.xml';
const INVENTED = 'https://ledger.harborvale.example/feed.xml';

/** The error a request ends with, whether it is thrown at once or emitted later. */
const outcomeOf = (start: () => http.ClientRequest): Promise<unknown> =>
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

const expectBlocked = (outcome: unknown): void => {
  expect(outcome).toBeInstanceOf(Error);
  expect(outcome instanceof Error ? outcome.message : String(outcome)).toBe(BLOCKED);
};

describe('outbound network access is blocked in tests (criterion 13)', () => {
  it('fetch rejects with the block message, before and after a loopback check', async () => {
    const loopback = await globalThis.fetch(LOOPBACK).then(
      () => 'a response arrived',
      (error: unknown) => error,
    );
    expectBlocked(loopback);
    const invented = await globalThis.fetch(INVENTED).then(
      () => 'a response arrived',
      (error: unknown) => error,
    );
    expectBlocked(invented);
  });

  it('fetch with a Request object is refused too', async () => {
    const outcome = await globalThis.fetch(new Request(LOOPBACK)).then(
      () => 'a response arrived',
      (error: unknown) => error,
    );
    expectBlocked(outcome);
  });

  it('node:http requests fail with the block message, through every entry point', async () => {
    expectBlocked(await outcomeOf(() => http.request(LOOPBACK)));
    expectBlocked(await outcomeOf(() => http.get(LOOPBACK)));
    expectBlocked(await outcomeOf(() => httpRequest(LOOPBACK)));
    expectBlocked(await outcomeOf(() => httpGet(LOOPBACK)));
    expectBlocked(
      await outcomeOf(() => http.request({ host: '127.0.0.1', port: 9, path: '/feed.xml' })),
    );
  });

  it('node:https requests fail with the block message, through every entry point', async () => {
    expectBlocked(await outcomeOf(() => https.request(LOOPBACK_TLS)));
    expectBlocked(await outcomeOf(() => https.get(LOOPBACK_TLS)));
    expectBlocked(await outcomeOf(() => httpsGet(LOOPBACK_TLS)));
    const loopback = await outcomeOf(() =>
      https.request({ host: '127.0.0.1', port: 9, path: '/feed.xml' }),
    );
    expectBlocked(loopback);
    expectBlocked(await outcomeOf(() => https.get(INVENTED)));
  });
});
