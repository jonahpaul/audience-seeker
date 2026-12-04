// docs/decisions/0003: the committed example file, and rules the other subject tests leave
// open. Every name, title and value here is invented.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import type { MatchContext, RoleTitle, SubjectConfig } from '../../src/domain/subject.js';
import { findSubject } from '../../src/domain/subject.js';
import { expectNoEcho, inventToken } from '../support/config-checks.js';
import {
  codePointLength,
  decodeSubjectFailure,
  decodeSubjectSuccess,
} from '../support/subject-checks.js';

const readJson = (url: URL): unknown => JSON.parse(readFileSync(url, 'utf8'));

const ALLOWED: MatchContext = { roleTitlesApply: true, referenceDate: '2025-06-15' };

describe('config/subject.example.json', () => {
  it('decodes to the hand-written expected value', () => {
    const input = readJson(new URL('../../config/subject.example.json', import.meta.url));
    const expected: SubjectConfig = {
      names: ['Mara Quill', 'Mara J. Quill', 'Quill, Mara'],
      roleTitles: [{ title: 'the Harbormaster', from: '2025-01-01', until: '2026-06-30' }],
      excerptChars: 280,
    };
    expect(decodeSubjectSuccess(input)).toEqual(expected);
  });
});

describe('decoding input that fails while it is read', () => {
  it('reports one issue at the root for a getter that throws, and keeps nothing from it', () => {
    const planted = inventToken(503);
    const input = {
      names: ['Mara Quill'],
      role_titles: [],
      get excerpt_chars(): number {
        throw new Error(planted);
      },
    };
    const error = decodeSubjectFailure(input);
    expect(error.issues).toEqual([{ path: '', code: 'wrong_type' }]);
    expectNoEcho(error, [planted]);
  });

  it('reports one issue at the root for a revoked proxy', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(decodeSubjectFailure(proxy).issues).toEqual([{ path: '', code: 'wrong_type' }]);
  });
});

describe('time proportional to the text length, at the configured maximums', () => {
  // 50 distinct names and 20 distinct titles of about 100 code points that share a long
  // prefix with a text made of that prefix's letter, so removing repeats does not help. A
  // matcher that restarts its comparison at every position does about 7 * 10^9 steps here
  // (10^6 positions, 70 phrases, about 97 equal code points each) and runs far past the
  // test timeout.
  const ONE_MIB = 1024 * 1024;
  const names = Array.from(
    { length: 50 },
    (_, j) => `${'a'.repeat(97)}${String(j).padStart(2, '0')}`,
  );
  const roleTitles: ReadonlyArray<RoleTitle> = Array.from({ length: 20 }, (_, j) => ({
    title: `${'a'.repeat(96)} t${String(j).padStart(2, '0')}`,
  }));
  const subject: SubjectConfig = { names, roleTitles, excerptChars: 1000 };

  it('returns null for 1 MiB of one repeated letter', () => {
    expect(findSubject('a'.repeat(ONE_MIB), subject, ALLOWED)).toBeNull();
  });

  it('finds the last name at the very end of 1 MiB of that letter', () => {
    const last = names[49] ?? '';
    const hit = findSubject(`${'a'.repeat(ONE_MIB)} ${last}`, subject, ALLOWED);
    expect(hit?.kind).toBe('name');
    expect(hit?.excerpt.endsWith(` ${last}`)).toBe(true);
    expect(hit?.excerpt.startsWith('…')).toBe(true);
    expect(codePointLength(hit?.excerpt ?? '')).toBe(1000);
  });
});
