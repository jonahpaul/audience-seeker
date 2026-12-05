// Page adapter (docs/decisions/0011; contracts C08, C10, C12, C18): an HTML page to FeedItems,
// one per listed entry, through CSS selectors that come from configuration.
//
// Pure and synchronous: no IO, no network, no clock. Everything here is fetched text, and it
// is only ever read as data (C12). The page is parsed by cheerio's `slim` entry (htmlparser2,
// as in the feed adapter), which builds a tree and nothing more: no script runs, and no frame,
// image, style sheet or link is loaded or requested. A link is resolved as text against the
// source's own address and stored; it is never followed. A `<base>` element is ignored.
//
// What it guards against:
// - A changed layout read as a quiet page (C08). A page in which `container` matches nothing,
//   or whose selectors cannot be parsed, is Malformed. Any text can be read as HTML, so an
//   empty body, plain text or JSON is Malformed by the same rule. Only a container that is
//   there and holds no entry is an empty success.
// - An entry read twice or inside another. Entries are found in one walk of the document in
//   document order, so an entry inside two containers is met once, and an entry inside
//   another entry is skipped (it is already part of the outer entry's text).
// - A date guessed from a page (C10): a date on an events page is the event's, not the
//   publication's, so `publishedAt` is always null.
// - One record replacing another. A link is the key only when no other kept entry shares
//   it; entries that share a link are keyed by their text.
// - Work that grows faster than the page. A body nested deeper than MAX_NESTING, or holding
//   more svg and math contexts, is Malformed before it is parsed (see "Nesting" below). Each selector is matched once over the document
//   and the result kept as a set; one walk finds the entries; each kept entry's subtree is
//   walked a fixed number of times, and kept entries never overlap. Matching a selector is
//   the selector engine's work, and the selectors are the owner's.
//
// Selector semantics: an element matches a selector as it would in the whole document, like
// `element.querySelectorAll` in a browser. An entry is an element matching `item` that has
// an element matching `container` among its ancestors; the title and the link are the first
// descendants of the entry, in document order, matching `title` and `link`.
import { createHash } from 'node:crypto';

import { type CheerioAPI, load } from 'cheerio/slim';
import { Result } from 'effect';

import type { PageMapping } from '../domain/config.js';
import type { FeedItem } from '../domain/records.js';
import {
  collapseWhiteSpace,
  type HtmlNode,
  isHtmlElement,
  type Malformed,
  plainTextOfNode,
  textOfNode,
} from './feed.js';

const MALFORMED: Malformed = { _tag: 'Malformed' };

/** Entries kept from one page (not nested, with text); the rest are not read. */
const MAX_ENTRIES = 500;

/** The longest link kept, in UTF-16 units: the longest key records.ts stores. */
const MAX_LINK_LENGTH = 500;

/** The longest title, in code points. A longer one is cut, with no ellipsis. */
const MAX_TITLE_CODE_POINTS = 200;

/** The part of a parsed node read here: an htmlparser2 node with its attributes. */
interface PageNode extends HtmlNode {
  readonly attribs?: Readonly<Record<string, string>>;
  readonly children?: ReadonlyArray<PageNode>;
}

// ---------------------------------------------------------------------------------------
// Nesting (docs/decisions/0011, "Nesting limit")
// ---------------------------------------------------------------------------------------
//
// The parser and the selector engine both slow down sharply on deeply nested elements, so a
// body nested deeper than MAX_NESTING is Malformed and never reaches the parser. The depth is
// found by one pass over the body that follows the installed htmlparser2 (10.1.0, HTML mode, as
// cheerio/slim runs it): its tokenizer decides what is a tag, and its stack of open elements
// decides what a tag opens or closes. Character references are passed over: they never hold
// a character that starts or ends a tag. The count is the depth of the elements with content
// in the tree the parser would build (and the empty p a lone `</p>` adds), so it is never
// less than that depth.
//
// A looser count, where every closing tag takes one away, would be defeated by tags that the
// parser treats differently: a closing tag with no open element of its name (`<div></b>`), a
// self-closed tag, which HTML keeps open outside `svg` and `math` (`<div/>`), and a closing
// tag whose element the parser has already closed implicitly (`<p><div></p>`). Each of these
// nests the real tree one deeper per repeat while such a count stays near zero.
//
// The parser also keeps a stack of svg and math contexts, which grows on every opening `svg`,
// `math` or integration element (`mi`, `title`, ...) and shrinks only on a closing tag of
// such a name. A self-closed or implicitly closed `<svg/>` grows it without adding depth, and
// each push onto it costs the parser time in proportion to its size, so the same limit
// applies to it.
//
// Should htmlparser2 change, these rules must be checked against it again: the property test
// in tests/property/page.property.test.ts compares this pass with the parser's tree.

/** The deepest nesting of elements read, and the most svg and math contexts held. */
const MAX_NESTING = 1000;

/** Elements without content: never on the stack of open elements. */
const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'basefont',
  'br',
  'col',
  'command',
  'embed',
  'frame',
  'hr',
  'image',
  'img',
  'input',
  'isindex',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const P_ONLY: ReadonlySet<string> = new Set(['p']);
const FORM_TAGS: ReadonlySet<string> = new Set([
  'input',
  'option',
  'optgroup',
  'select',
  'button',
  'datalist',
  'textarea',
]);
const TABLE_SECTIONS: ReadonlySet<string> = new Set(['thead', 'tbody']);
const DD_DT: ReadonlySet<string> = new Set(['dd', 'dt']);
const RT_RP: ReadonlySet<string> = new Set(['rt', 'rp']);

/** Opening a tag of the key's name first closes open elements of these names at the top. */
const OPEN_IMPLIES_CLOSE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['tr', new Set(['tr', 'th', 'td'])],
  ['th', new Set(['th'])],
  ['td', new Set(['thead', 'th', 'td'])],
  ['body', new Set(['head', 'link', 'script'])],
  ['li', new Set(['li'])],
  ['p', P_ONLY],
  ['h1', P_ONLY],
  ['h2', P_ONLY],
  ['h3', P_ONLY],
  ['h4', P_ONLY],
  ['h5', P_ONLY],
  ['h6', P_ONLY],
  ['select', FORM_TAGS],
  ['input', FORM_TAGS],
  ['output', FORM_TAGS],
  ['button', FORM_TAGS],
  ['datalist', FORM_TAGS],
  ['textarea', FORM_TAGS],
  ['option', new Set(['option'])],
  ['optgroup', new Set(['optgroup', 'option'])],
  ['dd', DD_DT],
  ['dt', DD_DT],
  ['address', P_ONLY],
  ['article', P_ONLY],
  ['aside', P_ONLY],
  ['blockquote', P_ONLY],
  ['details', P_ONLY],
  ['div', P_ONLY],
  ['dl', P_ONLY],
  ['fieldset', P_ONLY],
  ['figcaption', P_ONLY],
  ['figure', P_ONLY],
  ['footer', P_ONLY],
  ['form', P_ONLY],
  ['header', P_ONLY],
  ['hr', P_ONLY],
  ['main', P_ONLY],
  ['nav', P_ONLY],
  ['ol', P_ONLY],
  ['pre', P_ONLY],
  ['section', P_ONLY],
  ['table', P_ONLY],
  ['ul', P_ONLY],
  ['rt', RT_RP],
  ['rp', RT_RP],
  ['tbody', TABLE_SECTIONS],
  ['tfoot', TABLE_SECTIONS],
]);

/** Elements that start a context where `/>` closes a tag, and ones that end it again. */
const FOREIGN_ELEMENTS: ReadonlySet<string> = new Set(['math', 'svg']);
const INTEGRATION_ELEMENTS: ReadonlySet<string> = new Set([
  'mi',
  'mo',
  'mn',
  'ms',
  'mtext',
  'annotation-xml',
  'foreignobject',
  'desc',
  'title',
]);

const codesOf = (text: string): ReadonlyArray<number> =>
  Array.from(text, (character) => character.charCodeAt(0));

const CDATA_START = codesOf('CDATA[');
const CDATA_END = codesOf(']]>');
const COMMENT_END = codesOf('-->');
const SCRIPT_END = codesOf('</script');
const STYLE_END = codesOf('</style');
const TITLE_END = codesOf('</title');
const TEXTAREA_END = codesOf('</textarea');
const XMP_END = codesOf('</xmp');

const TAB = 0x09;
const LINE_FEED = 0x0a;
const FORM_FEED = 0x0c;
const CARRIAGE_RETURN = 0x0d;
const SPACE = 0x20;
const BANG = 0x21;
const DOUBLE_QUOTE = 0x22;
const SINGLE_QUOTE = 0x27;
const DASH = 0x2d;
const SLASH = 0x2f;
const LESS_THAN = 0x3c;
const EQUALS = 0x3d;
const GREATER_THAN = 0x3e;
const QUESTION_MARK = 0x3f;
const OPEN_SQUARE = 0x5b;
const LOWER_C = 0x63;
const LOWER_E = 0x65;
const LOWER_I = 0x69;
const LOWER_M = 0x6d;
const LOWER_S = 0x73;
const LOWER_T = 0x74;
const LOWER_X = 0x78;

const isSpaceCode = (code: number): boolean =>
  code === SPACE ||
  code === LINE_FEED ||
  code === TAB ||
  code === FORM_FEED ||
  code === CARRIAGE_RETURN;

const endsTagSection = (code: number): boolean =>
  code === SLASH || code === GREATER_THAN || isSpaceCode(code);

const isAsciiLetter = (code: number): boolean =>
  (code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a);

/** The tokenizer's states, as in htmlparser2. */
const TEXT = 1;
const BEFORE_TAG_NAME = 2;
const IN_TAG_NAME = 3;
const IN_SELF_CLOSING_TAG = 4;
const BEFORE_CLOSING_TAG_NAME = 5;
const IN_CLOSING_TAG_NAME = 6;
const AFTER_CLOSING_TAG_NAME = 7;
const BEFORE_ATTRIBUTE_NAME = 8;
const IN_ATTRIBUTE_NAME = 9;
const AFTER_ATTRIBUTE_NAME = 10;
const BEFORE_ATTRIBUTE_VALUE = 11;
const IN_ATTRIBUTE_VALUE_DOUBLE = 12;
const IN_ATTRIBUTE_VALUE_SINGLE = 13;
const IN_ATTRIBUTE_VALUE_UNQUOTED = 14;
const BEFORE_DECLARATION = 15;
const IN_DECLARATION = 16; // also a processing instruction and `</` without a letter
const BEFORE_COMMENT = 17;
const CDATA_SEQUENCE = 18;
const IN_COMMENT_LIKE = 19; // a comment or CDATA, up to its end sequence
const BEFORE_SPECIAL_S = 20;
const BEFORE_SPECIAL_T = 21;
const SPECIAL_START_SEQUENCE = 22;
const IN_SPECIAL_TAG = 23; // the raw text of script, style, title, textarea or xmp

/** What one pass over a body finds, as htmlparser2 would read it. */
export interface Nesting {
  /** The deepest nesting of elements with content (void elements and text aside). */
  readonly depth: number;
  /** The most svg, math and integration contexts held at once, beyond the parser's first. */
  readonly foreignContexts: number;
}

/**
 * The pass over the body, stopping as soon as either count goes above `limit`; the counts
 * returned are then the ones reached so far. One pass: every step moves forward or stays on
 * the same character for one change of state, and every element is opened and closed at
 * most once.
 */
const scanNesting = (body: string, limit: number): Nesting => {
  // The stack of open elements, with a count per name so that "is one open" is one lookup.
  const open: Array<string> = [];
  const openCount = new Map<string, number>();
  // True on top: inside svg or math, where `/>` closes the tag. htmlparser2 starts with false.
  const foreign: Array<boolean> = [false];
  let tagName = '';
  let deepest = 0;
  let mostForeign = 0;
  const result = (): Nesting => ({ depth: deepest, foreignContexts: mostForeign });
  const over = (): boolean => deepest > limit || mostForeign > limit;

  const push = (name: string): void => {
    open.push(name);
    openCount.set(name, (openCount.get(name) ?? 0) + 1);
    if (open.length > deepest) deepest = open.length;
  };
  const pushForeign = (context: boolean): void => {
    foreign.push(context);
    // The parser's own first entry is not counted.
    if (foreign.length - 1 > mostForeign) mostForeign = foreign.length - 1;
  };
  const pop = (): string | undefined => {
    const name = open.pop();
    if (name !== undefined) openCount.set(name, (openCount.get(name) ?? 1) - 1);
    return name;
  };

  const openTag = (written: string): void => {
    const name = written.toLowerCase();
    tagName = name;
    const closes = OPEN_IMPLIES_CLOSE.get(name);
    if (closes !== undefined) {
      for (let top = open.at(-1); top !== undefined && closes.has(top); top = open.at(-1)) pop();
    }
    if (VOID_ELEMENTS.has(name)) return;
    push(name);
    if (FOREIGN_ELEMENTS.has(name)) pushForeign(true);
    else if (INTEGRATION_ELEMENTS.has(name)) pushForeign(false);
  };

  const selfClose = (): void => {
    // Outside svg and math, HTML ignores the slash: the element stays open.
    if (foreign.at(-1) === true && open.at(-1) === tagName) pop();
  };

  const closeTag = (written: string): void => {
    const name = written.toLowerCase();
    if (FOREIGN_ELEMENTS.has(name) || INTEGRATION_ELEMENTS.has(name)) foreign.pop();
    if (VOID_ELEMENTS.has(name)) return;
    if ((openCount.get(name) ?? 0) === 0) {
      // With no open element of the name, nothing closes. A lone `</p>` adds an empty p
      // where it stands, one deeper than the open elements, and closes it at once.
      if (name === 'p' && open.length + 1 > deepest) deepest = open.length + 1;
      return;
    }
    let closed = pop();
    while (closed !== undefined && closed !== name) closed = pop();
  };

  const length = body.length;
  let i = 0;
  let state = TEXT;
  let start = 0; // where the current tag name starts
  let special = false; // the open tag being read is script, style, title, textarea or xmp
  let sequence = COMMENT_END;
  let matched = 0; // characters of `sequence` matched so far

  /** Moves to the next `code` after the current character; false (at the end) if none. */
  const fastForwardTo = (code: number): boolean => {
    const next = body.indexOf(String.fromCharCode(code), i + 1);
    if (next === -1) {
      i = length - 1;
      return false;
    }
    i = next;
    return true;
  };
  const startSpecial = (end: ReadonlyArray<number>): void => {
    special = true;
    sequence = end;
    matched = 4; // `<s`, `<t` or `<x` and the next letter are already read
    state = SPECIAL_START_SEQUENCE;
  };

  while (i < length) {
    const c = body.charCodeAt(i);
    let again = false; // read the same character again in the new state
    switch (state) {
      case TEXT: {
        const next = body.indexOf('<', i);
        if (next === -1) return result();
        i = next;
        state = BEFORE_TAG_NAME;
        break;
      }
      case BEFORE_TAG_NAME: {
        if (c === BANG) state = BEFORE_DECLARATION;
        else if (c === QUESTION_MARK) state = IN_DECLARATION;
        else if (isAsciiLetter(c)) {
          start = i;
          const lower = c | 0x20;
          if (lower === LOWER_S) state = BEFORE_SPECIAL_S;
          else if (lower === LOWER_T || lower === LOWER_X) state = BEFORE_SPECIAL_T;
          else state = IN_TAG_NAME;
        } else if (c === SLASH) state = BEFORE_CLOSING_TAG_NAME;
        else {
          state = TEXT;
          again = true;
        }
        break;
      }
      case IN_TAG_NAME: {
        if (endsTagSection(c)) {
          openTag(body.slice(start, i));
          if (over()) return result();
          state = BEFORE_ATTRIBUTE_NAME;
          again = true;
        }
        break;
      }
      case BEFORE_CLOSING_TAG_NAME: {
        if (c === GREATER_THAN) state = TEXT;
        else if (!isSpaceCode(c)) {
          state = isAsciiLetter(c) ? IN_CLOSING_TAG_NAME : IN_DECLARATION;
          start = i;
        }
        break;
      }
      case IN_CLOSING_TAG_NAME: {
        if (c === GREATER_THAN || isSpaceCode(c)) {
          closeTag(body.slice(start, i));
          if (over()) return result();
          state = AFTER_CLOSING_TAG_NAME;
          again = true;
        }
        break;
      }
      case AFTER_CLOSING_TAG_NAME:
      case IN_DECLARATION: {
        if (c === GREATER_THAN || fastForwardTo(GREATER_THAN)) state = TEXT;
        break;
      }
      case BEFORE_ATTRIBUTE_NAME: {
        if (c === GREATER_THAN) {
          state = special ? IN_SPECIAL_TAG : TEXT;
          matched = 0;
        } else if (c === SLASH) state = IN_SELF_CLOSING_TAG;
        else if (!isSpaceCode(c)) state = IN_ATTRIBUTE_NAME;
        break;
      }
      case IN_SELF_CLOSING_TAG: {
        if (c === GREATER_THAN) {
          selfClose();
          state = TEXT;
          special = false;
        } else if (!isSpaceCode(c)) {
          state = BEFORE_ATTRIBUTE_NAME;
          again = true;
        }
        break;
      }
      case IN_ATTRIBUTE_NAME: {
        if (c === EQUALS || endsTagSection(c)) {
          state = AFTER_ATTRIBUTE_NAME;
          again = true;
        }
        break;
      }
      case AFTER_ATTRIBUTE_NAME: {
        if (c === EQUALS) state = BEFORE_ATTRIBUTE_VALUE;
        else if (c === SLASH || c === GREATER_THAN) {
          state = BEFORE_ATTRIBUTE_NAME;
          again = true;
        } else if (!isSpaceCode(c)) state = IN_ATTRIBUTE_NAME;
        break;
      }
      case BEFORE_ATTRIBUTE_VALUE: {
        if (c === DOUBLE_QUOTE) state = IN_ATTRIBUTE_VALUE_DOUBLE;
        else if (c === SINGLE_QUOTE) state = IN_ATTRIBUTE_VALUE_SINGLE;
        else if (!isSpaceCode(c)) {
          state = IN_ATTRIBUTE_VALUE_UNQUOTED;
          again = true;
        }
        break;
      }
      case IN_ATTRIBUTE_VALUE_DOUBLE: {
        if (c === DOUBLE_QUOTE) state = BEFORE_ATTRIBUTE_NAME;
        break;
      }
      case IN_ATTRIBUTE_VALUE_SINGLE: {
        if (c === SINGLE_QUOTE) state = BEFORE_ATTRIBUTE_NAME;
        break;
      }
      case IN_ATTRIBUTE_VALUE_UNQUOTED: {
        if (c === GREATER_THAN || isSpaceCode(c)) {
          state = BEFORE_ATTRIBUTE_NAME;
          again = true;
        }
        break;
      }
      case BEFORE_DECLARATION: {
        if (c === OPEN_SQUARE) {
          state = CDATA_SEQUENCE;
          matched = 0;
        } else state = c === DASH ? BEFORE_COMMENT : IN_DECLARATION;
        break;
      }
      case CDATA_SEQUENCE: {
        if (c === CDATA_START[matched]) {
          matched += 1;
          if (matched === CDATA_START.length) {
            state = IN_COMMENT_LIKE;
            sequence = CDATA_END;
            matched = 0;
          }
        } else {
          matched = 0;
          state = IN_DECLARATION;
          again = true;
        }
        break;
      }
      case BEFORE_COMMENT: {
        if (c === DASH) {
          state = IN_COMMENT_LIKE;
          sequence = COMMENT_END;
          matched = 2; // `<!-->` is a whole comment
        } else state = IN_DECLARATION;
        break;
      }
      case IN_COMMENT_LIKE: {
        if (c === sequence[matched]) {
          matched += 1;
          if (matched === sequence.length) {
            state = TEXT;
            matched = 0;
          }
        } else if (matched === 0) {
          const first = sequence[0];
          if (first !== undefined && fastForwardTo(first)) matched = 1;
        } else if (c !== sequence[matched - 1]) {
          matched = 0; // a longer run such as `--->` still ends it
        }
        break;
      }
      case BEFORE_SPECIAL_S: {
        const lower = c | 0x20;
        if (lower === LOWER_C) startSpecial(SCRIPT_END);
        else if (lower === LOWER_T) startSpecial(STYLE_END);
        else {
          state = IN_TAG_NAME;
          again = true;
        }
        break;
      }
      case BEFORE_SPECIAL_T: {
        const lower = c | 0x20;
        if (lower === LOWER_I) startSpecial(TITLE_END);
        else if (lower === LOWER_E) startSpecial(TEXTAREA_END);
        else if (lower === LOWER_M) startSpecial(XMP_END);
        else {
          state = IN_TAG_NAME;
          again = true;
        }
        break;
      }
      case SPECIAL_START_SEQUENCE: {
        const atEnd = matched === sequence.length;
        const matches = atEnd ? endsTagSection(c) : (c | 0x20) === sequence[matched];
        if (matches && !atEnd) {
          matched += 1;
          break;
        }
        if (!matches) special = false;
        matched = 0;
        state = IN_TAG_NAME;
        again = true;
        break;
      }
      case IN_SPECIAL_TAG: {
        if (matched === sequence.length) {
          if (c === GREATER_THAN || isSpaceCode(c)) {
            special = false;
            start = i - sequence.length + 2; // the name, after `</`
            state = IN_CLOSING_TAG_NAME;
            again = true;
            break;
          }
          matched = 0;
        }
        if ((c | 0x20) === sequence[matched]) matched += 1;
        else if (matched === 0) {
          // In a title, character references are read, so there is no skipping ahead.
          if (sequence !== TITLE_END && fastForwardTo(LESS_THAN)) matched = 1;
        } else matched = c === LESS_THAN ? 1 : 0;
        break;
      }
      default:
        return result();
    }
    if (!again) i += 1;
  }
  return result();
};

/** True when the body is nested no deeper than MAX_NESTING and holds no more contexts. */
const nestingWithinLimit = (body: string): boolean => {
  const nesting = scanNesting(body, MAX_NESTING);
  return nesting.depth <= MAX_NESTING && nesting.foreignContexts <= MAX_NESTING;
};

/**
 * The whole pass's counts for a body, with no limit. Exported for the property test that
 * compares the pass with the parser (tests/property/page.property.test.ts); the adapter
 * itself uses only the limited pass.
 */
export const nestingOf = (body: string): Nesting => scanNesting(body, Number.POSITIVE_INFINITY);

// ---------------------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------------------

/** The elements of the document matching each selector of the mapping. */
interface Matches {
  readonly containers: ReadonlySet<unknown>;
  readonly items: ReadonlySet<unknown>;
  readonly titles: ReadonlySet<unknown> | null; // null: the mapping names no title
  readonly links: ReadonlySet<unknown> | null; // null: the mapping names no link
}

/**
 * Every selector matched once over the whole document, or null when one cannot be parsed.
 * The selection starts at the document root with `find`, never with `$(selector)`, which
 * would read a selector starting with `<` as markup to build.
 */
const matchAll = ($: CheerioAPI, mapping: PageMapping): Matches | null => {
  const select = (selector: string): ReadonlySet<unknown> =>
    new Set<unknown>($.root().find(selector).toArray());
  try {
    return {
      containers: select(mapping.container),
      items: select(mapping.item),
      titles: mapping.title === undefined ? null : select(mapping.title),
      links: mapping.link === undefined ? null : select(mapping.link),
    };
  } catch {
    // A selector that cannot be parsed. The error's message quotes the selector, so it is
    // not kept.
    return null;
  }
};

// ---------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------

/** One step of the walk: a node to enter, or the end of a container or an entry. */
type Step =
  | { readonly _tag: 'Enter'; readonly node: PageNode }
  | { readonly _tag: 'Leave'; readonly container: boolean; readonly entry: boolean };

const pushChildren = (stack: Array<Step>, node: PageNode): void => {
  const children = node.children ?? [];
  for (let i = children.length - 1; i >= 0; i -= 1) {
    const child = children[i];
    if (child !== undefined) stack.push({ _tag: 'Enter', node: child });
  }
};

/**
 * The entries to read, in document order: elements matching `item` with a container among
 * their ancestors and no other entry among them. The caller reads at most MAX_ENTRIES of them
 * that have text. One iterative walk, so deep nesting cannot exhaust the call stack.
 */
const entriesOf = (root: PageNode, matches: Matches): ReadonlyArray<PageNode> => {
  const entries: Array<PageNode> = [];
  const stack: Array<Step> = [{ _tag: 'Enter', node: root }];
  let containerDepth = 0;
  let entryDepth = 0;
  for (let step = stack.pop(); step !== undefined; step = stack.pop()) {
    if (step._tag === 'Leave') {
      if (step.container) containerDepth -= 1;
      if (step.entry) entryDepth -= 1;
      continue;
    }
    const node = step.node;
    if (isHtmlElement(node)) {
      // Inside a container means below one: a container is not inside itself.
      const entry = containerDepth > 0 && matches.items.has(node);
      if (entry && entryDepth === 0) entries.push(node);
      const container = matches.containers.has(node);
      if (container || entry) {
        stack.push({ _tag: 'Leave', container, entry });
        if (container) containerDepth += 1;
        if (entry) entryDepth += 1;
      }
    }
    pushChildren(stack, node);
  }
  return entries;
};

/** The first descendant of the node, in document order, that is in the set; else null. */
const firstDescendantIn = (node: PageNode, set: ReadonlySet<unknown>): PageNode | null => {
  const stack: Array<Step> = [];
  pushChildren(stack, node);
  for (let step = stack.pop(); step !== undefined; step = stack.pop()) {
    if (step._tag !== 'Enter') continue;
    if (set.has(step.node)) return step.node;
    pushChildren(stack, step.node);
  }
  return null;
};

// ---------------------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------------------

/** One White_Space character. Every one of them is a single UTF-16 code unit. */
const WHITE_SPACE_CHAR = /^\p{White_Space}$/u;

const isWhiteSpaceAt = (text: string, index: number): boolean =>
  WHITE_SPACE_CHAR.test(text.charAt(index));

/** White_Space removed from both ends by a scan from each end, as in the other adapters. */
const trimWhiteSpace = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && isWhiteSpaceAt(text, start)) start += 1;
  while (end > start && isWhiteSpaceAt(text, end - 1)) end -= 1;
  return text.slice(start, end);
};

/** A line break: line feed, vertical tab, form feed, carriage return, NEL, LS and PS. */
const LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/u;

/** Marks the end of a block element in the text the first line is taken from. */
const BLOCK_BREAK = '\n';

/**
 * The entry's first non-empty line, read before white space is collapsed: the start or end
 * of a block element and a line break both end a line. Its white space is then collapsed and
 * its ends trimmed.
 */
const firstLineOf = (node: PageNode): string => {
  for (const line of textOfNode(node, BLOCK_BREAK).split(LINE_BREAK)) {
    const collapsed = collapseWhiteSpace(line);
    if (collapsed !== '') return collapsed;
  }
  return '';
};

/** At most MAX_TITLE_CODE_POINTS code points, with no ellipsis and no space left at the end. */
const cutTitle = (title: string): string => {
  let units = 0;
  let count = 0;
  for (const codePoint of title) {
    if (count === MAX_TITLE_CODE_POINTS) return trimWhiteSpace(title.slice(0, units));
    units += codePoint.length;
    count += 1;
  }
  return title;
};

/**
 * The link's address when it is kept: the `href` trimmed and resolved against the page's
 * address (never a `<base>` element), giving an absolute http or https address without user
 * information and at most MAX_LINK_LENGTH long. Else null.
 */
const keptLink = (href: string | undefined, pageUrl: string): string | null => {
  if (href === undefined) return null;
  const written = trimWhiteSpace(href);
  if (written === '') return null;
  const resolved = URL.parse(written, pageUrl);
  if (resolved === null) return null;
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
  if (resolved.username !== '' || resolved.password !== '') return null;
  // Longer than a stored key may be (counted as records.ts counts it): the entry keeps a hash
  // key instead of being dropped for an unusable one.
  if (resolved.href.length > MAX_LINK_LENGTH) return null;
  return resolved.href;
};

/** `sha256:` and the lowercase hex SHA-256 of the text, whose white space is already collapsed. */
const textKey = (text: string): string =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

/** What is read from one kept entry, before its key is chosen. */
interface ReadEntry {
  readonly text: string;
  readonly title: string;
  readonly link: string | null;
}

const readEntry = (entry: PageNode, matches: Matches, pageUrl: string): ReadEntry | null => {
  // plainTextOfNode collapses runs of White_Space to single spaces and trims the ends, which
  // is also the form the key is hashed in.
  const text = plainTextOfNode(entry);
  if (text === '') return null;

  // The first element matching `title`; when there is none, or it has no text, the first line.
  const titleNode = matches.titles === null ? null : firstDescendantIn(entry, matches.titles);
  const titled = titleNode === null ? '' : plainTextOfNode(titleNode);
  const title = cutTitle(titled !== '' ? titled : firstLineOf(entry));

  const linkNode = matches.links === null ? null : firstDescendantIn(entry, matches.links);
  const link = linkNode === null ? null : keptLink(linkNode.attribs?.['href'], pageUrl);

  return { text, title, link };
};

/**
 * The items of the kept entries. The link is the key only when no other kept entry has the
 * same link: entries that share one (a common "book" address, or `#`) each keep it as `url`
 * and get the text key, so that none of them replaces another when records are merged.
 */
const itemsOf = (entries: ReadonlyArray<ReadEntry>, pageUrl: string): ReadonlyArray<FeedItem> => {
  const linkCount = new Map<string, number>();
  for (const { link } of entries) {
    if (link !== null) linkCount.set(link, (linkCount.get(link) ?? 0) + 1);
  }
  return entries.map(({ text, title, link }) => ({
    key: link !== null && linkCount.get(link) === 1 ? link : textKey(text),
    url: link ?? pageUrl,
    title,
    text,
    publishedAt: null,
  }));
};

// ---------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------

/** An HTML page to items, one per entry, through the source's mapping. Pure. */
export const parsePageItems = (
  body: string,
  mapping: PageMapping,
  pageUrl: string,
): Result.Result<ReadonlyArray<FeedItem>, Malformed> => {
  // A body nested too deeply never reaches the parser.
  if (!nestingWithinLimit(body)) return Result.fail(MALFORMED);
  const $ = load(body);
  const root: PageNode | undefined = $.root()[0];
  const matches = matchAll($, mapping);
  // A selector that cannot be parsed, or no container: the layout is not the one configured.
  if (root === undefined || matches === null || matches.containers.size === 0) {
    return Result.fail(MALFORMED);
  }

  const kept: Array<ReadEntry> = [];
  for (const entry of entriesOf(root, matches)) {
    if (kept.length === MAX_ENTRIES) break;
    const read = readEntry(entry, matches, pageUrl);
    if (read !== null) kept.push(read);
  }
  return Result.succeed(itemsOf(kept, pageUrl));
};
