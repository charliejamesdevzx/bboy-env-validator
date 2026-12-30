import { EnvError } from './errors.js';

/** Default ceiling on the size of an env file, in characters. */
export const MAX_INPUT_LENGTH = 1_000_000;

/**
 * @typedef {{ key: string, value: string, line: number }} Entry
 * @typedef {'malformed-line' | 'trailing-characters' | 'unterminated-quote' | 'nul-character'} SyntaxCode
 * @typedef {{ code: SyntaxCode, line: number, key?: string }} SyntaxProblem
 * @typedef {{ entries: Entry[], problems: SyntaxProblem[], complete: boolean }} ParsedEnv
 */

const ASSIGNMENT = /[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/y;
const REST_AFTER_QUOTE = /^[ \t]*(?:#[^\n]*)?$/;
/** @type {Record<string, string>} */
const ESCAPES = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };

/**
 * Reads a double-quoted value, which may span lines, with a linear scan.
 * @param {string} text
 * @param {number} start offset just after the opening quote
 */
function readDoubleQuoted(text, start) {
  /** @type {string[]} */
  const parts = [];
  let from = start;
  for (let pos = start; pos < text.length; pos++) {
    const char = text[pos];
    if (char === '"') {
      parts.push(text.slice(from, pos));
      return { value: parts.join(''), end: pos + 1 };
    }
    if (char === '\\') {
      const escaped = ESCAPES[text[pos + 1] ?? ''];
      if (escaped !== undefined) {
        parts.push(text.slice(from, pos), escaped);
        from = pos + 2;
      }
      pos++;
    }
  }
  return undefined;
}

/** @param {string} text @param {number} start */
function readSingleQuoted(text, start) {
  const end = text.slice(start, lineEnd(text, start)).indexOf("'");
  return end === -1 ? undefined : { value: text.slice(start, start + end), end: start + end + 1 };
}

/** @param {string} text @param {number} from */
function lineEnd(text, from) {
  const end = text.indexOf('\n', from);
  return end === -1 ? text.length : end;
}

/** Drops a trailing comment, which starts at a # preceded by a space or tab. @param {string} raw */
function readUnquoted(raw) {
  for (let hash = raw.indexOf('#'); hash !== -1; hash = raw.indexOf('#', hash + 1)) {
    const before = raw[hash - 1];
    if (before === ' ' || before === '\t') return raw.slice(0, hash).trim();
  }
  return raw.trim();
}

/**
 * Parses dotenv syntax. Values are literal text: variables are not expanded and nothing is ever
 * executed. The returned entries hold real values, so do not log them. Problems never do.
 * @param {string} input
 * @param {{ maxLength?: number }} [options]
 * @returns {ParsedEnv}
 */
export function parseEnv(input, { maxLength = MAX_INPUT_LENGTH } = {}) {
  if (typeof input !== 'string') throw new TypeError('Input must be a string');
  if (input.length > maxLength) throw new EnvError(`Input exceeds ${maxLength} characters`);
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  /** @type {Entry[]} */
  const entries = [];
  /** @type {SyntaxProblem[]} */
  const problems = [];
  let line = 1;
  let pos = 0;
  while (pos < text.length) {
    const end = lineEnd(text, pos);
    const content = text.slice(pos, end).trim();
    if (content === '' || content.startsWith('#')) {
      pos = end + 1;
      line++;
      continue;
    }
    ASSIGNMENT.lastIndex = pos;
    const found = ASSIGNMENT.exec(text);
    const key = found?.[1];
    if (!found || key === undefined) {
      problems.push({ code: 'malformed-line', line });
      pos = end + 1;
      line++;
      continue;
    }

    let start = pos + found[0].length;
    while (text[start] === ' ' || text[start] === '\t') start++;
    const quote = text[start];
    if (quote !== '"' && quote !== "'") {
      const value = readUnquoted(text.slice(pos + found[0].length, end));
      entries.push({ key, value, line });
      if (value.includes('\0')) problems.push({ code: 'nul-character', line, key });
      pos = end + 1;
      line++;
      continue;
    }

    const quoted =
      quote === '"' ? readDoubleQuoted(text, start + 1) : readSingleQuoted(text, start + 1);
    if (!quoted) {
      // There is no telling where the value ends, so reading on could mistake part of it for keys.
      problems.push({ code: 'unterminated-quote', line, key });
      return { entries, problems, complete: false };
    }
    entries.push({ key, value: quoted.value, line });
    if (quoted.value.includes('\0')) problems.push({ code: 'nul-character', line, key });
    const rest = lineEnd(text, quoted.end);
    if (!REST_AFTER_QUOTE.test(text.slice(quoted.end, rest))) {
      problems.push({ code: 'trailing-characters', line, key });
    }
    for (let i = pos; i <= rest; i++) if (text[i] === '\n') line++;
    pos = rest + 1;
  }
  return { entries, problems, complete: true };
}
