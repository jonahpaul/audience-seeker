// Canonical JSON text (docs/decisions/0004; contract C13).
//
// Pure: no IO, no clock, no environment access.
//
// The text is written here rather than by JSON.stringify of a key-sorted copy: JavaScript
// objects iterate integer-like keys ('9', '10') first and in numeric order, whatever order
// they were inserted in, so only writing the keys out ourselves gives code-unit order.

const INDENT = '  ';

/** The error for a value JSON cannot represent. Its message names the kind, never the value. */
const unrepresentable = (kind: string): TypeError =>
  new TypeError(`encodeCanonical: ${kind} cannot be represented as JSON`);

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isPlainObject = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const write = (value: unknown, indent: string, ancestors: Set<object>, out: string[]): void => {
  if (value === null) {
    out.push('null');
    return;
  }
  switch (typeof value) {
    case 'boolean':
      out.push(value ? 'true' : 'false');
      return;
    case 'number':
      if (!Number.isFinite(value)) throw unrepresentable('a non-finite number');
      out.push(JSON.stringify(value));
      return;
    case 'string':
      out.push(JSON.stringify(value));
      return;
    case 'undefined':
      throw unrepresentable('undefined');
    case 'function':
      throw unrepresentable('a function');
    case 'symbol':
      throw unrepresentable('a symbol');
    case 'bigint':
      throw unrepresentable('a bigint');
    case 'object':
      break;
  }
  if (ancestors.has(value)) throw unrepresentable('a cyclic value');
  const inner = indent + INDENT;
  if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    if (items.length === 0) {
      out.push('[]');
      return;
    }
    ancestors.add(value);
    out.push('[\n');
    // An indexed loop, so that a hole is visited: it reads as undefined and throws.
    for (let index = 0; index < items.length; index++) {
      out.push(inner);
      write(items[index], inner, ancestors, out);
      out.push(index === items.length - 1 ? '\n' : ',\n');
    }
    out.push(indent, ']');
    ancestors.delete(value);
    return;
  }
  // A Date, Map or class instance would lose its content, so only plain objects are written.
  if (!isPlainObject(value)) throw unrepresentable('an object that is not plain');
  const record = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record).sort(byCodeUnit);
  if (keys.length === 0) {
    out.push('{}');
    return;
  }
  ancestors.add(value);
  out.push('{\n');
  keys.forEach((key, index) => {
    out.push(inner, JSON.stringify(key), ': ');
    write(record[key], inner, ancestors, out);
    out.push(index === keys.length - 1 ? '\n' : ',\n');
  });
  out.push(indent, '}');
  ancestors.delete(value);
};

/** JSON text with a fixed layout, so equal values always give equal bytes. Throws on a value JSON cannot represent. */
export const encodeCanonical = (value: unknown): string => {
  const out: string[] = [];
  write(value, '', new Set(), out);
  out.push('\n');
  return out.join('');
};
