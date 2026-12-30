import { EnvError } from './errors.js';
import { parseEnv } from './parse.js';
import { parseSchema } from './schema.js';

export { EnvError } from './errors.js';
export { MAX_INPUT_LENGTH, parseEnv } from './parse.js';
export { MAX_SCHEMA_LENGTH, parseSchema, TYPES } from './schema.js';

/**
 * @typedef {import('./schema.js').Rule} Rule
 * @typedef {import('./parse.js').SyntaxCode | 'missing' | 'empty' | 'invalid' | 'unknown' | 'duplicate'} ProblemCode
 * @typedef {{ code: ProblemCode, message: string, line?: number, key?: string, secret?: true }} Problem
 * @typedef {{ valid: boolean, problems: Problem[] }} Report
 */

const CONVENTIONAL_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
const INTEGER = /^-?\d+$/;
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const EMAIL_LOCAL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const URL_START = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]/;

/** @type {Record<import('./parse.js').SyntaxCode, string>} */
const SYNTAX_MESSAGES = {
  'malformed-line': 'is not a KEY=value line',
  'trailing-characters': 'has text after the closing quote',
  'unterminated-quote': 'opens a quote that is never closed; nothing after it was checked',
  'nul-character': 'contains a NUL character',
};

/** @param {string} value */
function isEmail(value) {
  const at = value.lastIndexOf('@');
  const labels = value.slice(at + 1).split('.');
  return (
    value.length <= 254 &&
    EMAIL_LOCAL.test(value.slice(0, Math.max(at, 0))) &&
    labels.length >= 2 &&
    labels.every((label) => DOMAIN_LABEL.test(label))
  );
}

/**
 * @param {number} value
 * @param {Rule} rule
 */
function rangeProblem(value, { min, max }) {
  if (min !== undefined && value < min) return `must be at least ${min}`;
  if (max !== undefined && value > max) return `must be at most ${max}`;
  return undefined;
}

/**
 * Describes what is wrong with a value in terms of the rule alone, never of the value.
 * @param {string} value
 * @param {Rule} rule
 * @returns {string | undefined}
 */
function valueProblem(value, rule) {
  switch (rule.type) {
    case 'integer':
      if (!INTEGER.test(value) || !Number.isSafeInteger(Number(value))) {
        return 'must be a whole number';
      }
      return rangeProblem(Number(value), rule);
    case 'number':
      if (!NUMBER.test(value) || !Number.isFinite(Number(value))) return 'must be a number';
      return rangeProblem(Number(value), rule);
    case 'port':
      if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535) {
        return 'must be a port from 1 to 65535';
      }
      return rangeProblem(Number(value), rule);
    case 'boolean':
      return ['true', 'false', '1', '0'].includes(value)
        ? undefined
        : 'must be true, false, 1 or 0';
    case 'enum':
      return rule.values?.includes(value) ? undefined : 'must be one of the values in the schema';
    case 'url':
      if (!URL_START.test(value) || /[\s\p{Cc}]/u.test(value) || !URL.canParse(value)) {
        return 'must be a URL with a scheme and host';
      }
      break;
    case 'email':
      if (!isEmail(value)) return 'must be an email address';
      break;
  }
  if (rule.minLength !== undefined && value.length < rule.minLength) {
    return `must have at least ${rule.minLength} characters`;
  }
  if (rule.maxLength !== undefined && value.length > rule.maxLength) {
    return `must have at most ${rule.maxLength} characters`;
  }
  return undefined;
}

/**
 * Validates env file text against a schema. The report never contains a value, or any other text
 * from the file except variable names. The name of an undeclared variable is withheld when it
 * might be a fragment of a secret that was pasted over several lines.
 * @param {string} text
 * @param {unknown} schema JSON text, or an object of the same shape
 * @returns {Report}
 */
export function validateEnv(text, schema) {
  const { variables, allowUnknown } = parseSchema(schema);
  const { entries, problems: syntax, complete } = parseEnv(text);
  /** @type {Problem[]} */
  const problems = [];

  /** @param {string} key */
  const nameable = (key) =>
    variables.has(key) || (syntax.length === 0 && CONVENTIONAL_NAME.test(key));
  /**
   * @param {ProblemCode} code
   * @param {string} detail
   * @param {string} [key]
   * @param {number} [line]
   */
  const report = (code, detail, key, line) => {
    const shown = key !== undefined && nameable(key) ? key : undefined;
    const subject = shown ?? (key === undefined ? '' : 'a variable (name withheld)');
    problems.push({
      code,
      message: [line === undefined ? '' : `line ${line}:`, subject, detail]
        .filter((part) => part !== '')
        .join(' '),
      ...(line !== undefined && { line }),
      ...(shown !== undefined && { key: shown }),
      ...(shown !== undefined && variables.get(shown)?.secret && { secret: true }),
    });
  };

  for (const { code, line, key } of syntax) report(code, SYNTAX_MESSAGES[code], key, line);
  const damaged = new Set(syntax.map(({ line }) => line));
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const { key, value, line } of entries) {
    const first = seen.get(key);
    if (first === undefined) seen.set(key, line);
    else report('duplicate', `is already set on line ${first}`, key, line);
    const rule = variables.get(key);
    if (!rule) {
      if (!allowUnknown && first === undefined)
        report('unknown', 'is not in the schema', key, line);
    } else if (value === '') {
      if (!rule.allowEmpty) report('empty', 'is empty', key, line);
    } else if (!damaged.has(line)) {
      const problem = valueProblem(value, rule);
      if (problem) report('invalid', problem, key, line);
    }
  }
  if (complete) {
    for (const [key, rule] of variables) {
      if (rule.required && !seen.has(key)) report('missing', 'is required but not set', key);
    }
  }
  problems.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity) || 0);
  return { valid: problems.length === 0, problems };
}

/** Keeps schema text on one comment line and free of control characters. @param {string} text */
const oneLine = (text) => text.replace(/[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();

/** @param {Rule} rule */
function describe(rule) {
  const facts = [rule.required ? 'required' : 'optional', rule.type];
  if (rule.values) facts.push(`one of: ${rule.values.map(oneLine).join(', ')}`);
  if (rule.min !== undefined) facts.push(`min ${rule.min}`);
  if (rule.max !== undefined) facts.push(`max ${rule.max}`);
  if (rule.minLength !== undefined) facts.push(`min length ${rule.minLength}`);
  if (rule.maxLength !== undefined) facts.push(`max length ${rule.maxLength}`);
  if (rule.secret) facts.push('secret');
  return facts.join('; ');
}

/**
 * Builds .env.example text from a schema, with every value blank.
 * @param {unknown} schema
 */
export function exampleFromSchema(schema) {
  return [...parseSchema(schema).variables]
    .map(([name, rule]) => {
      const description = oneLine(rule.description ?? '');
      return `${description && `# ${description}\n`}# ${describe(rule)}\n${name}=\n`;
    })
    .join('\n');
}

/**
 * Builds .env.example text from an env file, keeping only variable names. Comments are dropped
 * because they may hold old secrets. A file that is not entirely clear is refused, because part
 * of a secret could then be taken for a name.
 * @param {string} text
 */
export function exampleFromEnv(text) {
  const { entries, problems } = parseEnv(text);
  const [problem] = problems;
  if (problem) throw new EnvError(`Line ${problem.line} ${SYNTAX_MESSAGES[problem.code]}`);
  const unusual = entries.find(({ key }) => !CONVENTIONAL_NAME.test(key));
  if (unusual) {
    throw new EnvError(
      `The name on line ${unusual.line} is not in capitals, or is over 64 characters, and may be part of a value. Generate the example from a schema instead`,
    );
  }
  if (entries.length === 0) throw new EnvError('The env file sets no variables');
  return [...new Set(entries.map(({ key }) => `${key}=\n`))].join('');
}
