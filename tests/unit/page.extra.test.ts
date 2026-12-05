// Edge cases of parsePageItems (docs/decisions/0011) that the implementation settled beyond the
// test author's cases: selectors match as in the whole document (like querySelectorAll), an
// entry is below a container and not the container itself, the title and the link are found
// among the entry's descendants only, the first matching link decides, the 500 limit counts
// kept entries only, and the rules of the first line and of the 200-character cut.
// Then the details settled after review: the nesting limit of 1,000, read the way htmlparser2
// nests elements and holds svg and math contexts; the first line as the title when the title
// element has no text; links longer than a stored key; links shared by several entries; and
// the kept link as the parsed address.
// Every name, place and host is invented; hosts are under .example.
import { createHash } from 'node:crypto';

import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';

import { parsePageItems } from '../../src/adapters/page.js';
import type { PageMapping, Source } from '../../src/domain/config.js';
import { type FeedItem, makeEvidence, mergeEvidence } from '../../src/domain/records.js';
import type { SubjectConfig } from '../../src/domain/subject.js';
import { asSourceId } from '../support/config-checks.js';

const PAGE_URL = 'https://hall.lakemoor.example/whats-on/';

const MAPPING: PageMapping = {
  container: 'main .listing',
  item: 'div.entry',
  title: 'h2',
  link: 'a.details',
};
const BARE: PageMapping = { container: 'main .listing', item: 'div.entry' };

const itemsOf = (body: string, mapping: PageMapping = MAPPING): ReadonlyArray<FeedItem> => {
  const result = parsePageItems(body, mapping, PAGE_URL);
  if (Result.isFailure(result)) throw new Error('expected items, got Malformed');
  return result.success;
};

const onlyItem = (body: string, mapping: PageMapping = MAPPING): FeedItem => {
  const items = itemsOf(body, mapping);
  expect(items).toHaveLength(1);
  const [item] = items;
  if (item === undefined) throw new Error('expected one item');
  return item;
};

const pageOf = (...entries: ReadonlyArray<string>): string =>
  `<html><body><main><div class="listing">${entries.join('')}</div></main></body></html>`;

const entry = (inner: string): string => `<div class="entry">${inner}</div>`;

const hashKey = (text: string): string =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

describe('selectors match as in the whole document', () => {
  it('an item selector that names the container as well finds the entries', () => {
    const body = pageOf(entry('<h2>Choir evening</h2>'), entry('<h2>Pottery fair</h2>'));
    const mapping = { ...MAPPING, item: 'main .listing > div.entry' };
    expect(itemsOf(body, mapping).map((item) => item.title)).toEqual([
      'Choir evening',
      'Pottery fair',
    ]);
  });

  it('a title selector that names the entry as well finds the title', () => {
    const body = pageOf(entry('<p>Posted.</p><h2>Choir evening</h2>'));
    expect(onlyItem(body, { ...MAPPING, title: 'div.entry h2' }).title).toBe('Choir evening');
  });

  it('a link selector that names the entry as well finds the link', () => {
    const body = pageOf(entry('<h2>Choir</h2><a class="details" href="choir/">More</a>'));
    const item = onlyItem(body, { ...MAPPING, link: 'main div.entry a' });
    expect(item.url).toBe(`${PAGE_URL}choir/`);
  });
});

describe('entries, titles and links are below their ancestors, never the element itself', () => {
  it('a container that also matches the item selector is not its own entry', () => {
    const body = '<main><section class="listing"><p>Nothing yet.</p></section></main>';
    expect(itemsOf(body, { ...BARE, item: 'section' })).toEqual([]);
  });

  it('a title selector that matches only the entry itself falls back to the first line', () => {
    const body = pageOf(entry('<h2>Choir evening</h2><p>In the hall.</p>'));
    expect(onlyItem(body, { ...MAPPING, title: 'div.entry' }).title).toBe('Choir evening');
  });

  it('a link selector that matches only the entry itself keeps no link', () => {
    const body = pageOf('<div class="entry" href="self/"><h2>Choir</h2></div>');
    const item = onlyItem(body, { ...MAPPING, link: 'div.entry' });
    expect(item.url).toBe(PAGE_URL);
    expect(item.key).toBe(hashKey('Choir'));
  });
});

describe('the link', () => {
  it('is decided by the first matching element: one without href keeps no link', () => {
    const links = '<a class="details">More</a><a class="details" href="later/">Later</a>';
    const item = onlyItem(pageOf(entry(`<h2>Choir</h2>${links}`)));
    expect(item.url).toBe(PAGE_URL);
    expect(item.key).toBe(hashKey('Choir MoreLater'));
  });

  it('an absolute http link is kept', () => {
    const href = 'http://tickets.lakemoor.example/choir';
    const item = onlyItem(pageOf(entry(`<h2>Choir</h2><a class="details" href="${href}">x</a>`)));
    expect(item.url).toBe(href);
    expect(item.key).toBe(href);
  });

  it('a link with a password and no user name is not kept', () => {
    const href = 'https://:PLANTEDpassword@tickets.lakemoor.example/choir';
    const item = onlyItem(pageOf(entry(`<h2>Choir</h2><a class="details" href="${href}">x</a>`)));
    expect(item.url).toBe(PAGE_URL);
    expect(JSON.stringify(item).includes('PLANTED')).toBe(false);
  });

  it('a link that cannot be parsed is not kept', () => {
    const href = 'https://[tickets.lakemoor.example/choir';
    const item = onlyItem(pageOf(entry(`<h2>Choir</h2><a class="details" href="${href}">x</a>`)));
    expect(item.url).toBe(PAGE_URL);
    expect(item.key).toBe(hashKey('Choir x'));
  });
});

describe('the 500 limit counts kept entries only', () => {
  const numbered = (n: number): string =>
    entry(`<h2>Event ${n}</h2><a class="details" href="e-${n}/">x</a>`);

  it('a nested entry does not count: an outer entry and 499 more give 500 items', () => {
    const nested = entry(`<h2>Outer</h2>${entry('<h2>Inner</h2>')}`);
    const rest = Array.from({ length: 499 }, (_, i) => numbered(i + 1));
    const items = itemsOf(pageOf(nested, ...rest));
    expect(items).toHaveLength(500);
    expect(items[0]?.title).toBe('Outer');
    expect(items.at(-1)?.title).toBe('Event 499');
  });

  it('an entry without text does not count: an empty entry and 500 more give 500 items', () => {
    const rest = Array.from({ length: 500 }, (_, i) => numbered(i + 1));
    const items = itemsOf(pageOf(entry(' '), ...rest));
    expect(items).toHaveLength(500);
    expect(items.at(-1)?.title).toBe('Event 500');
  });

  it('60 entries that each hold ten elements also matching item give 60 items', () => {
    // Counting every matching element met, 500 would run out after about 45 entries.
    const inner = entry('detail').repeat(10);
    const entries = Array.from({ length: 60 }, (_, i) => entry(`<h2>Event ${i + 1}</h2>${inner}`));
    const titles = itemsOf(pageOf(...entries)).map((item) => item.title);
    expect(titles).toEqual(Array.from({ length: 60 }, (_, i) => `Event ${i + 1}`));
  });
});

describe('the first line', () => {
  const titleOf = (inner: string): string => onlyItem(pageOf(entry(inner)), BARE).title;

  it('ends at the end of a block element even with no line break in the source', () => {
    expect(titleOf('<div>Choir evening</div><div>In the hall.</div>')).toBe('Choir evening');
  });

  it('ends at a br element', () => {
    expect(titleOf('Choir evening<br>In the hall.')).toBe('Choir evening');
  });

  it('ends at a carriage return and at a line separator', () => {
    expect(titleOf('Choir evening\rIn the hall.')).toBe('Choir evening');
    expect(titleOf('Choir evening\u2028In the hall.')).toBe('Choir evening');
  });

  it('does not end at an inline element', () => {
    expect(titleOf('<b>Choir</b> <i>evening</i>\n<p>In the hall.</p>')).toBe('Choir evening');
  });

  it('has its inner white space collapsed', () => {
    expect(titleOf('<h2>Choir \t\u00A0 evening</h2><p>In the hall.</p>')).toBe('Choir evening');
  });

  it('skips lines of white space only, and the text of a script', () => {
    const inner = '<script>var PLANTEDword = 1;</script>\n \t \n<h2>Choir evening</h2>';
    expect(titleOf(inner)).toBe('Choir evening');
  });
});

describe('the 200-character cut', () => {
  it('counts characters, not UTF-16 units, and splits none', () => {
    const letter = '\u{1D49C}';
    const item = onlyItem(pageOf(entry(`<h2>${letter.repeat(250)}</h2>`)));
    expect(Array.from(item.title)).toHaveLength(200);
    expect(item.title).toBe(letter.repeat(200));
  });

  it('leaves no white space at the end of a cut title', () => {
    const heading = `${'a'.repeat(199)} ${'b'.repeat(20)}`;
    const item = onlyItem(pageOf(entry(`<h2>${heading}</h2>`)));
    expect(item.title).toBe('a'.repeat(199));
  });
});

// ---------------------------------------------------------------------------------------
// Details settled after review
// ---------------------------------------------------------------------------------------

const expectMalformed = (body: string, mapping: PageMapping = MAPPING): void => {
  const result = parsePageItems(body, mapping, PAGE_URL);
  if (Result.isSuccess(result)) {
    throw new Error(`expected Malformed, got a success with ${result.success.length} items`);
  }
  expect(result.failure).toEqual({ _tag: 'Malformed' });
};

/** The container and one entry: three elements deep (main, the list, the entry). */
const LISTING = '<main><div class="listing"><div class="entry">Choir evening</div></div></main>';

/** The listing inside `wrappers` nested div elements, all closed. */
const wrapped = (wrappers: number, inner: string = LISTING): string =>
  `${'<div>'.repeat(wrappers)}${inner}${'</div>'.repeat(wrappers)}`;

/** A page whose one entry holds `inner` after its title. */
const pageAround = (inner: string): string => pageOf(entry(`<h2>Choir evening</h2>${inner}`));

const expectReadOnce = (body: string): void => {
  expect(itemsOf(body).map((item) => item.title)).toEqual(['Choir evening']);
};

describe('the nesting limit: 1,000 elements deep, read as the parser nests them', () => {
  it('a page nested exactly 1,000 deep (wrappers, container and entry) is read', () => {
    expectReadOnce(wrapped(997));
  });

  it('a page nested 1,001 deep is Malformed', () => {
    expectMalformed(wrapped(998));
  });

  const VOIDS = ['br', 'img', 'input', 'meta', 'link', 'hr', 'area', 'base', 'col', 'embed'];
  const MORE_VOIDS = ['source', 'track', 'wbr'];

  it('6,000 void elements left unclosed add no depth', () => {
    const names = [...VOIDS, ...MORE_VOIDS];
    const voids = Array.from({ length: 6000 }, (_, i) => `<${names[i % names.length]}>`);
    expectReadOnce(pageAround(voids.join('')));
  });

  it('6,000 sibling elements, each opened and closed, add one level, not 6,000', () => {
    expectReadOnce(pageAround('<span>x</span>'.repeat(6000)));
  });

  const hidden: ReadonlyArray<readonly [string, string, string]> = [
    ['a comment', '<!--', '-->'],
    ['a CDATA section', '<![CDATA[', ']]>'],
    ['a script', '<script>', '</script>'],
    ['a style element', '<style>', '</style>'],
    ['a textarea', '<textarea>', '</textarea>'],
    ['a title element', '<title>', '</title>'],
  ];
  for (const [name, open, close] of hidden) {
    it(`6,000 nested tags written inside ${name} add no depth`, () => {
      const body = `${open}${'<div>'.repeat(6000)}${close}${pageOf(entry('<h2>Choir evening</h2>'))}`;
      expectReadOnce(body);
    });
  }

  it('closing tags with no open element of their name take nothing away', () => {
    // The parser ignores </b> here, so each repeat nests one div deeper.
    expectMalformed(wrapped(0, `${'<div></b>'.repeat(1001)}${LISTING}`));
  });

  it('a self-closed tag outside svg and math stays open, as HTML keeps it', () => {
    expectMalformed(wrapped(0, `${'<div/>'.repeat(1001)}${LISTING}`));
  });

  it('inside svg a self-closed tag is closed: 6,000 of them add no depth', () => {
    expectReadOnce(pageAround(`<svg>${'<path d="M0 0"/>'.repeat(6000)}</svg>`));
  });

  it('a closing tag whose element the parser already closed closes nothing else', () => {
    // Opening a div closes the open p, so the following </p> finds no p and the div stays.
    expectMalformed(wrapped(0, `${'<p><div></p>'.repeat(1001)}${LISTING}`));
  });

  it('list items and paragraphs left unclosed close each other: 6,000 add no depth', () => {
    expectReadOnce(pageAround(`<ul>${'<li>item'.repeat(6000)}</ul>${'<p>para'.repeat(6000)}`));
  });

  it('a closing tag closes every element opened inside its own', () => {
    expectReadOnce(pageAround('<div><span>x</div>'.repeat(6000)));
  });

  it('the empty p that a lone </p> adds counts one level below the open elements', () => {
    // Open elements reach 1,000 at the entry; the p the parser adds there is the 1,001st.
    const inner = '<main><div class="listing"><div class="entry">Choir</p></div></div></main>';
    expectMalformed(wrapped(997, inner));
  });
});

describe('the svg and math contexts the parser holds are limited to 1,000 as well', () => {
  // The first <svg/> stays open, as HTML keeps it; each later one opens and closes inside the
  // svg context. Every one of them adds a context, and only a closing </svg> takes one away.
  const page = pageOf(entry('<h2>Choir evening</h2>'));

  it('1,000 self-closed svg tags after the page are read', () => {
    expectReadOnce(`${page}${'<svg/>'.repeat(1000)}`);
  });

  it('1,001 self-closed svg tags after the page are Malformed', () => {
    expectMalformed(`${page}${'<svg/>'.repeat(1001)}`);
  });

  it('1,001 svg elements closed by a closing b tag are Malformed', () => {
    expectMalformed(`${page}${'<b><svg></b>'.repeat(1001)}`);
  });

  it('1,001 mi elements closed by a closing b tag are Malformed', () => {
    expectMalformed(`${page}${'<b><mi></b>'.repeat(1001)}`);
  });

  it('svg elements opened and closed in turn hold one context: 6,000 are read', () => {
    expectReadOnce(`${page}${'<svg><path d="M0 0"/></svg>'.repeat(6000)}`);
  });
});

describe('the nesting limit keeps an expensive body away from the parser', () => {
  // Each body is about 2 MB. Without the limit the parser takes minutes over each (over four
  // minutes for the nested tags; over 20 seconds for the svg tags before selector matching);
  // the pass refuses each after reading a small part of it. The test timeout is the check.
  it('a 2 MB body of nested opening tags is Malformed quickly', () => {
    const body = '<div>'.repeat(400_000);
    expect(body.length).toBe(2_000_000);
    expectMalformed(body);
  });

  it('a 2 MB body of self-closed svg tags is Malformed quickly', () => {
    const body = '<svg/>'.repeat(333_333);
    expect(body.length).toBe(1_999_998);
    expectMalformed(body);
  });
});

describe('the most expensive bodies the limit lets through are read in reasonable time', () => {
  // Measured on the development machine at about 0.3 s and 0.6 s; the test timeout is the
  // check. Each comes as close to the limit and to 2 MB as the body allows.
  it('999 open elements, then unmatched closing tags up to 2 MB', () => {
    // Each </x> makes the parser look for an open x among all 999.
    const head = `${'<b>'.repeat(996)}<main><div class="listing"><div class="entry">Choir evening`;
    const body = `${head}${'</x>'.repeat(Math.floor((2_000_000 - head.length) / 4))}`;
    expect(body.length).toBeGreaterThan(1_999_990);
    expectReadOnce(body);
  });

  it('a 999-deep wrapper holding 2 MB of elements that match the end of the container', () => {
    // Each element matches `.event-list`, so the selector engine looks for main among all its
    // 999 ancestors.
    const head = `<main>${'<div>'.repeat(998)}`;
    const unit = '<i class="event-list"></i>';
    const body = `${head}${unit.repeat(Math.floor((2_000_000 - head.length) / unit.length))}`;
    expect(body.length).toBeGreaterThan(1_999_970);
    const mapping = { container: 'main .event-list', item: 'article.event' };
    expect(itemsOf(body, mapping)).toEqual([]);
  });
});

describe('the title falls back to the first line when its element has no text', () => {
  it('an empty first title element gives the first line, not a later title element', () => {
    const inner = '<h2> </h2><p>Choir evening</p><h2>Later heading</h2>';
    expect(onlyItem(pageOf(entry(inner))).title).toBe('Choir evening');
  });

  it('a title element holding only a script gives the first line', () => {
    const inner = '<h2><script>var PLANTEDword = 1;</script></h2><p>Pottery fair</p>';
    const item = onlyItem(pageOf(entry(inner)));
    expect(item.title).toBe('Pottery fair');
    expect(JSON.stringify(item).includes('PLANTED')).toBe(false);
  });
});

describe('a link longer than a stored key is not kept', () => {
  const BASE = 'https://tickets.lakemoor.example/';
  /** An absolute link of exactly `length` UTF-16 units, the way records.ts counts a key. */
  const linkOf = (length: number): string => `${BASE}${'a'.repeat(length - BASE.length)}`;
  const TEXT = 'Mara Quill sings at the choir evening. More';
  const linkedItem = (href: string): FeedItem =>
    onlyItem(
      pageOf(
        entry(
          `<h2>Mara Quill sings at the choir evening.</h2><a class="details" href="${href}">More</a>`,
        ),
      ),
    );

  it('a link of 500 characters is kept as url and key', () => {
    const href = linkOf(500);
    expect(href.length).toBe(500);
    const item = linkedItem(href);
    expect(item.url).toBe(href);
    expect(item.key).toBe(href);
  });

  it('a link of 501 characters is not kept: page address as url, a sha256: key', () => {
    const href = linkOf(501);
    expect(href.length).toBe(501);
    const item = linkedItem(href);
    expect(item.text).toBe(TEXT);
    expect(item.url).toBe(PAGE_URL);
    expect(item.key).toBe(hashKey(TEXT));
  });

  it('the entry with the 501-character link still becomes a record when it matches', () => {
    const source: Source = {
      id: asSourceId('src-005'),
      status: 'active',
      adapter: 'page',
      url: PAGE_URL,
      cadenceMinutes: 60,
      authority: 'organizer_first_party',
      roleTitlesApply: false,
      page: MAPPING,
    };
    const subject: SubjectConfig = { names: ['Mara Quill'], roleTitles: [], excerptChars: 280 };
    const record = makeEvidence({
      item: linkedItem(linkOf(501)),
      source,
      subject,
      timeZone: 'Etc/UTC',
      today: '2026-03-14',
    });
    expect(record).not.toBeNull();
    expect(record?.itemKey).toBe(hashKey(TEXT));
    expect(record?.url).toBe(PAGE_URL);
  });
});

describe('a link shared by several entries is not their key', () => {
  const SUBJECT_TEXT = (n: string): string => `<h2>Mara Quill at the ${n}</h2>`;
  const linked = (place: string, href: string): string =>
    entry(`${SUBJECT_TEXT(place)}<a class="details" href="${href}">Book</a>`);
  const OWN = 'https://tickets.lakemoor.example/choir';

  const shared: ReadonlyArray<readonly [string, string, string]> = [
    ['the same href="#"', '#', `${PAGE_URL}#`],
    [
      'the same booking address',
      'https://tickets.lakemoor.example/book',
      'https://tickets.lakemoor.example/book',
    ],
  ];
  for (const [name, href, resolved] of shared) {
    it(`two entries with ${name} keep it as url and get different text keys`, () => {
      const items = itemsOf(
        pageOf(linked('quay', href), linked('hall', href), linked('choir', OWN)),
      );
      expect(items.map((item) => item.url)).toEqual([resolved, resolved, OWN]);
      expect(items[0]?.key).toBe(hashKey('Mara Quill at the quay Book'));
      expect(items[1]?.key).toBe(hashKey('Mara Quill at the hall Book'));
      expect(items[0]?.key).not.toBe(items[1]?.key);
      // The third entry's link is its own, so it stays the key.
      expect(items[2]?.key).toBe(OWN);
    });
  }

  it('both entries that share a link are stored as two records', () => {
    const href = 'https://tickets.lakemoor.example/book';
    const items = itemsOf(pageOf(linked('quay', href), linked('hall', href)));
    const source: Source = {
      id: asSourceId('src-005'),
      status: 'active',
      adapter: 'page',
      url: PAGE_URL,
      cadenceMinutes: 60,
      authority: 'organizer_first_party',
      roleTitlesApply: false,
      page: MAPPING,
    };
    const subject: SubjectConfig = { names: ['Mara Quill'], roleTitles: [], excerptChars: 280 };
    const records = items.flatMap((item) => {
      const record = makeEvidence({
        item,
        source,
        subject,
        timeZone: 'Etc/UTC',
        today: '2026-03-14',
      });
      return record === null ? [] : [record];
    });
    expect(records).toHaveLength(2);
    const merged = mergeEvidence([], records);
    expect(merged.evidence).toHaveLength(2);
    expect(merged.added).toHaveLength(2);
    expect(merged.evidence.map((record) => record.url)).toEqual([href, href]);
  });
});

describe('a kept link is the parsed address, fragment included', () => {
  it('upper-case scheme and host and a default port are normalised; the fragment stays', () => {
    const href = 'HTTPS://Tickets.LAKEMOOR.Example:443/Book/Seat?row=4#seat-4';
    const body = pageOf(entry(`<h2>Choir</h2><a class="details" href="${href}">More</a>`));
    const item = onlyItem(body);
    const expected = 'https://tickets.lakemoor.example/Book/Seat?row=4#seat-4';
    expect(item.url).toBe(expected);
    expect(item.key).toBe(expected);
  });
});
