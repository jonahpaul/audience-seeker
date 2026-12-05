// Feed adapter (docs/decisions/0006; contracts C08 and C12): RSS 2.0 or Atom text to
// FeedItems, and HTML or text to plain text.
//
// Pure and synchronous: no IO, no network, no clock. Everything here is fetched text, and it
// is only ever read as data (C12).
//
// Well-formedness is decided here, not by the XML parser. fast-xml-parser builds a tree from
// almost anything: a truncated document, mismatched end tags and plain text all parse
// without an error, and its bundled validator accepts undeclared named entities, two
// self-closing roots and an `&` in an attribute value. A broken or changed feed must never
// look like a feed with no entries (C08), so `checkDocument` below reads the whole document
// against the XML 1.0 grammar first and rejects anything that is not well-formed, including
// every DOCTYPE. The parser then only ever sees a well-formed document with no DOCTYPE, no
// processing instructions and no comments, and its own entity handling is switched off: the
// five XML entities and numeric character references are decoded here.
//
// HTML is read with cheerio's `slim` entry (htmlparser2). The main `cheerio` entry imports
// undici for `fromURL`, and importing undici installs its own agent as the process-wide
// dispatcher that the platform `fetch` uses; a text function has no reason to touch that.
// Neither parser fetches anything or runs scripts: they build a tree and nothing more.
import { load } from 'cheerio/slim';
import { Result } from 'effect';
import { XMLParser } from 'fast-xml-parser';

import { isRecord } from '../domain/decoding.js';
import type { FeedItem } from '../domain/records.js';

export interface Malformed {
  readonly _tag: 'Malformed';
}

const MALFORMED: Malformed = { _tag: 'Malformed' };

/** Entries read from one document, in document order; the rest are ignored. */
const MAX_ENTRIES = 500;

// ---------------------------------------------------------------------------------------
// Plain text
// ---------------------------------------------------------------------------------------

/** A run of Unicode White_Space characters (the convention of src/domain/subject.ts). */
const WHITE_SPACE_RUN = /\p{White_Space}+/gu;

/** Elements whose content is never text. */
const DROPPED = new Set(['script', 'style', 'template', 'noscript']);

/** Elements that separate words: a space where each starts and where each ends. */
const BLOCK = new Set([
  'p',
  'div',
  'br',
  'li',
  'ul',
  'ol',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'tr',
  'td',
  'th',
  'blockquote',
  'section',
  'article',
  'header',
  'footer',
  'pre',
  'hr',
  'figure',
  'figcaption',
  'dl',
  'dt',
  'dd',
]);

/** Node types of htmlparser2's elements (`script` and `style` have types of their own). */
const ELEMENT_TYPES = new Set(['tag', 'script', 'style']);

/** The part of an htmlparser2 node that is read here (and by the page adapter). */
export interface HtmlNode {
  readonly type: string;
  readonly name?: string;
  readonly data?: string;
  readonly children?: ReadonlyArray<HtmlNode>;
}

/** True for an element node: a tag, a script or a style. */
export const isHtmlElement = (node: HtmlNode): boolean => ELEMENT_TYPES.has(node.type);

/** Runs of White_Space become one space; a space at either end is removed. */
export const collapseWhiteSpace = (text: string): string => {
  const collapsed = text.replace(WHITE_SPACE_RUN, ' ');
  const start = collapsed.startsWith(' ') ? 1 : 0;
  const end =
    collapsed.length > start && collapsed.endsWith(' ') ? collapsed.length - 1 : collapsed.length;
  return collapsed.slice(start, end);
};

/**
 * The text of a node and its descendants with character references decoded (the parser has
 * done that) and white space as written, and `blockMark` where each block element starts and
 * where it ends. The content of dropped elements, comments and directives is left out.
 */
export const textOfNode = (node: HtmlNode, blockMark: string): string => {
  // Iterative, so that deeply nested markup cannot exhaust the call stack.
  const out: string[] = [];
  const pending: Array<HtmlNode | string> = [node];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    if (typeof item === 'string') {
      out.push(item);
      continue;
    }
    if (item.type === 'text') {
      out.push(item.data ?? '');
      continue;
    }
    const isElement = isHtmlElement(item);
    if (!isElement && item.type !== 'root') continue; // comments, directives
    const name = isElement ? (item.name ?? '').toLowerCase() : '';
    if (DROPPED.has(name)) continue;
    const block = BLOCK.has(name);
    if (block) {
      out.push(blockMark);
      pending.push(blockMark);
    }
    const children = item.children ?? [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (child !== undefined) pending.push(child);
    }
  }
  return out.join('');
};

/** The plain text of a parsed node, by the rules of `toPlainText`. Pure. */
export const plainTextOfNode = (node: HtmlNode): string =>
  collapseWhiteSpace(textOfNode(node, ' '));

/** HTML or text to plain text: tags removed, character references decoded. Pure. */
export const toPlainText = (markup: string): string => {
  // Without `<` or `&` there is nothing to parse, and the parser would return the text as is.
  if (!markup.includes('<') && !markup.includes('&')) return collapseWhiteSpace(markup);

  const root: HtmlNode | undefined = load(markup).root()[0];
  if (root === undefined) return '';
  return plainTextOfNode(root);
};

// ---------------------------------------------------------------------------------------
// Well-formedness
// ---------------------------------------------------------------------------------------

/** A character that XML 1.0 does not allow anywhere, including an unpaired surrogate. */
const NOT_XML_CHAR = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;

/**
 * An XML 1.0 Name (fifth edition): a NameStartChar, then NameChars. The combining marks
 * U+0300–036F that NameChar adds are a class of their own, so no class puts a combining
 * mark after another character.
 */
const NAME =
  /[:A-Z_a-z\u{C0}-\u{D6}\u{D8}-\u{F6}\u{F8}-\u{2FF}\u{370}-\u{37D}\u{37F}-\u{1FFF}\u{200C}-\u{200D}\u{2070}-\u{218F}\u{2C00}-\u{2FEF}\u{3001}-\u{D7FF}\u{F900}-\u{FDCF}\u{FDF0}-\u{FFFD}\u{10000}-\u{EFFFF}](?:[:A-Z_a-z\u{C0}-\u{D6}\u{D8}-\u{F6}\u{F8}-\u{2FF}\u{370}-\u{37D}\u{37F}-\u{1FFF}\u{200C}-\u{200D}\u{2070}-\u{218F}\u{2C00}-\u{2FEF}\u{3001}-\u{D7FF}\u{F900}-\u{FDCF}\u{FDF0}-\u{FFFD}\u{10000}-\u{EFFFF}\-.0-9\u{B7}\u{203F}-\u{2040}]|[\u{300}-\u{36F}])*/uy;

/** The XML declaration, which may only open the document. */
const XML_DECLARATION =
  /<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*\?>/y;

/** The only references there are without a DTD: the five XML entities and numeric ones. */
const REFERENCE = /&(?:#x([0-9A-Fa-f]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/y;
const REFERENCES = /&(?:#x([0-9A-Fa-f]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g;

const PREDEFINED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const isXmlChar = (code: number): boolean =>
  code === 0x9 ||
  code === 0xa ||
  code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0x10ffff);

/** The text a reference stands for, or null when it names a character XML does not allow. */
const referenceText = (
  hex: string | undefined,
  decimal: string | undefined,
  named: string | undefined,
): string | null => {
  if (named !== undefined) return PREDEFINED[named] ?? null;
  const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(decimal ?? '', 10);
  return Number.isSafeInteger(code) && isXmlChar(code) ? String.fromCodePoint(code) : null;
};

/** Decodes the references of a text that `checkDocument` accepted. */
const decodeReferences = (text: string): string =>
  text.includes('&')
    ? text.replace(
        REFERENCES,
        (whole: string, hex?: string, decimal?: string, named?: string) =>
          referenceText(hex, decimal, named) ?? whole,
      )
    : text;

/** Every `&` in the text starts a reference that `decodeReferences` can decode. */
const referencesAreValid = (text: string): boolean => {
  for (let amp = text.indexOf('&'); amp >= 0; amp = text.indexOf('&', REFERENCE.lastIndex)) {
    REFERENCE.lastIndex = amp;
    const match = REFERENCE.exec(text);
    if (match === null || referenceText(match[1], match[2], match[3]) === null) return false;
  }
  return true;
};

const LT = 0x3c;
const GT = 0x3e;
const SLASH = 0x2f;
const BANG = 0x21;
const QUESTION = 0x3f;
const EQUALS = 0x3d;
const DOUBLE_QUOTE = 0x22;
const SINGLE_QUOTE = 0x27;

const isXmlSpace = (code: number): boolean =>
  code === 0x20 || code === 0x9 || code === 0xa || code === 0xd;

const skipSpace = (doc: string, from: number): number => {
  let i = from;
  while (isXmlSpace(doc.charCodeAt(i))) i += 1;
  return i;
};

/** The name at `from`, or null. */
const nameAt = (doc: string, from: number): string | null => {
  NAME.lastIndex = from;
  const match = NAME.exec(doc);
  if (match === null) return null;
  // U+1680 and U+FEFF are name characters in XML, but the parser splits names at any `\s`
  // of JavaScript, so it would read such a name as a different one. Refused.
  return /\s/u.test(match[0]) ? null : match[0];
};

/** The index after a comment starting at `from`, or -1 when it is not well-formed. */
const commentEnd = (doc: string, from: number): number => {
  const close = doc.indexOf('-->', from + 4);
  if (close < 0) return -1;
  const body = doc.slice(from + 4, close);
  return body.includes('--') || body.endsWith('-') ? -1 : close + 3;
};

/** The index after a processing instruction starting at `from`, or -1. */
const processingInstructionEnd = (doc: string, from: number): number => {
  const target = nameAt(doc, from + 2);
  // A target of `xml` in any case is reserved; the declaration is read separately.
  if (target === null || target.toLowerCase() === 'xml') return -1;
  const after = from + 2 + target.length;
  if (doc.startsWith('?>', after)) return after + 2;
  if (!isXmlSpace(doc.charCodeAt(after))) return -1;
  const close = doc.indexOf('?>', after);
  return close < 0 ? -1 : close + 2;
};

/**
 * Reads the document against the XML 1.0 grammar. Returns null when it is not well-formed
 * or declares a DOCTYPE; otherwise the document with the byte order mark, the XML
 * declaration, comments and processing instructions removed, which leaves the same
 * elements, attributes and text.
 */
const checkDocument = (doc: string): string | null => {
  if (NOT_XML_CHAR.test(doc)) return null;

  const kept: string[] = [];
  let keptFrom = 0;
  const drop = (from: number, to: number): void => {
    kept.push(doc.slice(keptFrom, from));
    keptFrom = to;
  };

  let i = 0;
  if (doc.charCodeAt(0) === 0xfeff) {
    drop(0, 1);
    i = 1;
  }
  if (doc.startsWith('<?xml', i) && nameAt(doc, i + 2) === 'xml') {
    XML_DECLARATION.lastIndex = i;
    if (!XML_DECLARATION.test(doc)) return null;
    drop(i, XML_DECLARATION.lastIndex);
    i = XML_DECLARATION.lastIndex;
  }

  const open: string[] = [];
  let seenRoot = false;
  const length = doc.length;
  while (i < length) {
    const code = doc.charCodeAt(i);

    if (code !== LT) {
      if (open.length === 0) {
        // Outside the root element only white space is allowed.
        if (!isXmlSpace(code)) return null;
        i += 1;
        continue;
      }
      const next = doc.indexOf('<', i);
      const end = next < 0 ? length : next;
      const text = doc.slice(i, end);
      if (text.includes(']]>') || !referencesAreValid(text)) return null;
      i = end;
      continue;
    }

    const second = doc.charCodeAt(i + 1);

    if (second === BANG) {
      if (doc.startsWith('<!--', i)) {
        const end = commentEnd(doc, i);
        if (end < 0) return null;
        drop(i, end);
        i = end;
        continue;
      }
      if (open.length > 0 && doc.startsWith('<![CDATA[', i)) {
        const close = doc.indexOf(']]>', i + 9);
        if (close < 0) return null;
        i = close + 3;
        continue;
      }
      // A DOCTYPE, or any other declaration: never accepted (C12).
      return null;
    }

    if (second === QUESTION) {
      const end = processingInstructionEnd(doc, i);
      if (end < 0) return null;
      drop(i, end);
      i = end;
      continue;
    }

    if (second === SLASH) {
      const name = nameAt(doc, i + 2);
      if (name === null || open.pop() !== name) return null;
      i = skipSpace(doc, i + 2 + name.length);
      if (doc.charCodeAt(i) !== GT) return null;
      i += 1;
      continue;
    }

    // A start tag or an empty-element tag.
    if (seenRoot && open.length === 0) return null; // a second root element
    const name = nameAt(doc, i + 1);
    if (name === null) return null;
    seenRoot = true;
    i += 1 + name.length;
    const attributes = new Set<string>();
    for (;;) {
      const at = skipSpace(doc, i);
      const c = doc.charCodeAt(at);
      if (c === GT) {
        open.push(name);
        i = at + 1;
        break;
      }
      if (c === SLASH) {
        if (doc.charCodeAt(at + 1) !== GT) return null;
        i = at + 2;
        break;
      }
      if (at === i) return null; // an attribute must follow white space
      const attribute = nameAt(doc, at);
      if (attribute === null || attributes.has(attribute)) return null;
      attributes.add(attribute);
      i = skipSpace(doc, at + attribute.length);
      if (doc.charCodeAt(i) !== EQUALS) return null;
      i = skipSpace(doc, i + 1);
      const quote = doc.charCodeAt(i);
      if (quote !== DOUBLE_QUOTE && quote !== SINGLE_QUOTE) return null;
      const close = doc.indexOf(String.fromCharCode(quote), i + 1);
      if (close < 0) return null;
      const value = doc.slice(i + 1, close);
      if (value.includes('<') || !referencesAreValid(value)) return null;
      i = close + 1;
    }
  }

  if (!seenRoot || open.length > 0) return null;
  kept.push(doc.slice(keptFrom));
  return kept.join('');
};

// ---------------------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------------------

type XmlNode =
  | { readonly kind: 'text'; readonly text: string } // references decoded
  | { readonly kind: 'cdata'; readonly text: string } // as written
  | {
      readonly kind: 'element';
      readonly name: string;
      readonly attributes: ReadonlyMap<string, string>; // references decoded
      readonly children: ReadonlyArray<XmlNode>;
    };
type XmlElement = Extract<XmlNode, { readonly kind: 'element' }>;

const TEXT_KEY = '#text';
const CDATA_KEY = '#cdata';
const ATTRIBUTES_KEY = ':@';
const ATTRIBUTE_PREFIX = '@_';

/**
 * Builds the tree only; `checkDocument` has already decided well-formedness. Every value is
 * kept as a string (`parseTagValue`, `parseAttributeValue`), white space is kept for the
 * text of markup (`trimValues`), and no entity is expanded by the parser (`processEntities`).
 */
const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: ATTRIBUTE_PREFIX,
  textNodeName: TEXT_KEY,
  cdataPropName: CDATA_KEY,
  commentPropName: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: false,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  removeNSPrefix: false,
  allowBooleanAttributes: false,
  unpairedTags: [],
  stopNodes: [],
  maxNestedTags: 100,
});

const attributesOf = (raw: unknown): ReadonlyMap<string, string> | null => {
  const attributes = new Map<string, string>();
  if (raw === undefined) return attributes;
  if (!isRecord(raw)) return null;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string' || !key.startsWith(ATTRIBUTE_PREFIX)) return null;
    attributes.set(key.slice(ATTRIBUTE_PREFIX.length), decodeReferences(value));
  }
  return attributes;
};

const cdataText = (raw: unknown): string | null => {
  if (!Array.isArray(raw)) return null;
  const parts: ReadonlyArray<unknown> = raw;
  let text = '';
  for (const part of parts) {
    const value = isRecord(part) ? part[TEXT_KEY] : undefined;
    if (typeof value !== 'string') return null;
    text += value;
  }
  return text;
};

/** The parser's ordered output as nodes, or null for any shape it should not have. */
const toNodes = (raw: unknown): ReadonlyArray<XmlNode> | null => {
  if (!Array.isArray(raw)) return null;
  const entries: ReadonlyArray<unknown> = raw;
  const nodes: XmlNode[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) return null;
    const keys = Object.keys(entry).filter((key) => key !== ATTRIBUTES_KEY);
    const key = keys[0];
    if (keys.length !== 1 || key === undefined) return null;
    const value = entry[key];
    if (key === TEXT_KEY) {
      if (typeof value !== 'string') return null;
      nodes.push({ kind: 'text', text: decodeReferences(value) });
    } else if (key === CDATA_KEY) {
      // `[{ '#text': content }]`, the content as written: CDATA is never decoded.
      const text = cdataText(value);
      if (text === null) return null;
      nodes.push({ kind: 'cdata', text });
    } else {
      const children = toNodes(value);
      const attributes = attributesOf(entry[ATTRIBUTES_KEY]);
      if (children === null || attributes === null) return null;
      nodes.push({ kind: 'element', name: key, attributes, children });
    }
  }
  return nodes;
};

const elementsOf = (node: XmlElement, name: string): ReadonlyArray<XmlElement> =>
  node.children.filter(
    (child): child is XmlElement => child.kind === 'element' && child.name === name,
  );

const firstElement = (node: XmlElement, name: string): XmlElement | undefined =>
  elementsOf(node, name)[0];

/** The XML text content: the text and CDATA of every descendant, in order. */
const textContent = (node: XmlElement): string =>
  node.children
    .map((child) => (child.kind === 'element' ? textContent(child) : child.text))
    .join('');

/** One White_Space character. Every one of them is a single UTF-16 code unit. */
const WHITE_SPACE_CHAR = /^\p{White_Space}$/u;

const isWhiteSpaceAt = (text: string, index: number): boolean =>
  WHITE_SPACE_CHAR.test(text.charAt(index));

/**
 * White_Space removed from both ends, by a scan from each end. Linear: a single regular
 * expression with a branch anchored at the end would retry that branch at every position of
 * a white-space run inside the text, which is quadratic in the run's length.
 */
const trimWhiteSpace = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && isWhiteSpaceAt(text, start)) start += 1;
  while (end > start && isWhiteSpaceAt(text, end - 1)) end -= 1;
  return text.slice(start, end);
};

/** The trimmed text content of the first child of that name, or null when there is none. */
const trimmedText = (node: XmlElement, name: string): string | null => {
  const element = firstElement(node, name);
  if (element === undefined) return null;
  const text = trimWhiteSpace(textContent(element));
  return text === '' ? null : text;
};

/** Elements with no content in HTML: written without an end tag. */
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

const escapeText = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const localName = (name: string): string => name.slice(name.lastIndexOf(':') + 1);

/**
 * The content of an element as HTML for `toPlainText`.
 *
 * `html`: the usual feed convention. Decoded text and CDATA are themselves markup (escaped
 * HTML), and any child element is kept as a tag.
 *
 * `xhtml`: Atom content of type `xhtml` arrives as elements. Their text is text, so it is
 * escaped again, and `toPlainText` applies the same block and inline rules to the elements.
 */
const markupOf = (node: XmlElement, mode: 'html' | 'xhtml'): string =>
  node.children
    .map((child) => {
      if (child.kind !== 'element') return mode === 'xhtml' ? escapeText(child.text) : child.text;
      const name = localName(child.name);
      if (VOID.has(name.toLowerCase())) return `<${name}>`;
      return `<${name}>${markupOf(child, mode)}</${name}>`;
    })
    .join('');

const plainTextOf = (node: XmlElement | undefined, mode: 'html' | 'xhtml' = 'html'): string =>
  node === undefined ? '' : toPlainText(markupOf(node, mode));

// ---------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------

const rssItem = (item: XmlElement): FeedItem | null => {
  const url = trimmedText(item, 'link');
  const key = trimmedText(item, 'guid') ?? url;
  if (key === null) return null;
  const encoded = plainTextOf(firstElement(item, 'content:encoded'));
  return {
    key,
    url,
    title: plainTextOf(firstElement(item, 'title')),
    text: encoded !== '' ? encoded : plainTextOf(firstElement(item, 'description')),
    publishedAt: trimmedText(item, 'pubDate'),
  };
};

const attribute = (node: XmlElement, name: string): string | undefined => {
  const value = node.attributes.get(name);
  return value === undefined ? undefined : trimWhiteSpace(value);
};

/** The `href` of the first link whose `rel` is absent or `alternate` and that has one. */
const atomUrl = (entry: XmlElement): string | null => {
  for (const link of elementsOf(entry, 'link')) {
    const rel = attribute(link, 'rel');
    if (rel !== undefined && rel !== 'alternate') continue;
    const href = attribute(link, 'href');
    if (href !== undefined && href !== '') return href;
  }
  return null;
};

/**
 * An Atom text construct (`title`, `summary`, `content`) read by its `type`: `html` is
 * escaped HTML and goes through `toPlainText`; `xhtml` arrives as elements; anything else,
 * `text` or no type at all, is literal text, so nothing in it is read as a tag and only the
 * whitespace rule applies (`Oakmere&lt;Thornbury` gives `Oakmere<Thornbury`).
 */
const atomText = (node: XmlElement | undefined): string => {
  if (node === undefined) return '';
  const type = attribute(node, 'type');
  if (type === 'html') return plainTextOf(node, 'html');
  if (type === 'xhtml') return plainTextOf(node, 'xhtml');
  return collapseWhiteSpace(textContent(node));
};

const atomEntry = (entry: XmlElement): FeedItem | null => {
  const url = atomUrl(entry);
  const key = trimmedText(entry, 'id') ?? url;
  if (key === null) return null;
  const content = atomText(firstElement(entry, 'content'));
  return {
    key,
    url,
    title: atomText(firstElement(entry, 'title')),
    text: content !== '' ? content : atomText(firstElement(entry, 'summary')),
    publishedAt: trimmedText(entry, 'published') ?? trimmedText(entry, 'updated'),
  };
};

const readEntries = (
  entries: ReadonlyArray<XmlElement>,
  read: (entry: XmlElement) => FeedItem | null,
): ReadonlyArray<FeedItem> =>
  entries
    .slice(0, MAX_ENTRIES)
    .map(read)
    .filter((item): item is FeedItem => item !== null);

/** RSS 2.0 or Atom text to items. Pure. */
export const parseFeed = (body: string): Result.Result<ReadonlyArray<FeedItem>, Malformed> => {
  const checked = checkDocument(body);
  if (checked === null) return Result.fail(MALFORMED);

  let raw: unknown;
  try {
    raw = parser.parse(checked);
  } catch {
    // The parser's own limits (nesting depth, reserved names) also make a document unreadable.
    return Result.fail(MALFORMED);
  }
  const nodes = toNodes(raw);
  const roots = (nodes ?? []).filter((node): node is XmlElement => node.kind === 'element');
  const root = roots[0];
  if (roots.length !== 1 || root === undefined) return Result.fail(MALFORMED);

  if (root.name === 'rss') {
    const channel = firstElement(root, 'channel');
    if (channel === undefined) return Result.fail(MALFORMED);
    return Result.succeed(readEntries(elementsOf(channel, 'item'), rssItem));
  }
  if (root.name === 'feed') {
    return Result.succeed(readEntries(elementsOf(root, 'entry'), atomEntry));
  }
  return Result.fail(MALFORMED);
};
