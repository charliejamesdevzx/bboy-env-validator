import { EnvError } from './errors.js';

/** Ceiling on the size of a schema file, in characters. */
export const MAX_SCHEMA_LENGTH = 1_000_000;
export const TYPES = /** @type {const} */ ([
  'string',
  'integer',
  'number',
  'boolean',
  'url',
  'email',
  'port',
  'enum',
]);

/**
 * @typedef {(typeof TYPES)[number]} Type
 * @typedef {{
 *   type: Type, required: boolean, allowEmpty: boolean, secret: boolean,
 *   min?: number, max?: number, minLength?: number, maxLength?: number,
 *   values?: string[], description?: string,
 * }} Rule
 * @typedef {{ variables: Map<string, Rule>, allowUnknown: boolean }} Schema
 */

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_NAME_LENGTH = 200;
const COMMON = ['type', 'required', 'allowEmpty', 'secret', 'description'];
const RANGE = ['min', 'max'];
const LENGTH = ['minLength', 'maxLength'];
/** @type {Record<Type, string[]>} */
const EXTRA = {
  string: LENGTH,
  url: LENGTH,
  email: LENGTH,
  integer: RANGE,
  number: RANGE,
  port: RANGE,
  boolean: [],
  enum: ['values'],
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {unknown} value @returns {value is Type} */
const isType = (value) => TYPES.some((type) => type === value);

/**
 * @param {Record<string, unknown>} raw
 * @param {string} key
 * @param {boolean} fallback
 * @param {string} name
 */
function flag(raw, key, fallback, name) {
  const value = raw[key] === undefined ? fallback : raw[key];
  if (typeof value !== 'boolean')
    throw new EnvError(`Schema: ${name}.${key} must be true or false`);
  return value;
}

/**
 * @param {string} name
 * @param {unknown} raw
 * @returns {Rule}
 */
function parseRule(name, raw) {
  if (!isObject(raw)) throw new EnvError(`Schema: ${name} must be an object`);
  const { type = 'string', description, values } = raw;
  if (!isType(type)) {
    throw new EnvError(`Schema: ${name}.type must be one of ${TYPES.join(', ')}`);
  }
  const allowed = [...COMMON, ...EXTRA[type]];
  if (Object.keys(raw).some((key) => !allowed.includes(key))) {
    throw new EnvError(
      `Schema: ${name} has an unsupported property; ${type} accepts ${allowed.join(', ')}`,
    );
  }
  /** @type {Rule} */
  const rule = {
    type,
    required: flag(raw, 'required', true, name),
    allowEmpty: flag(raw, 'allowEmpty', false, name),
    secret: flag(raw, 'secret', false, name),
  };
  for (const [low, high] of /** @type {const} */ ([
    ['min', 'max'],
    ['minLength', 'maxLength'],
  ])) {
    for (const key of [low, high]) {
      const limit = raw[key];
      if (limit === undefined) continue;
      const valid =
        typeof limit === 'number' &&
        Number.isFinite(limit) &&
        (key === 'min' || key === 'max' || (Number.isInteger(limit) && limit >= 0));
      if (!valid) throw new EnvError(`Schema: ${name}.${key} is not a valid limit`);
      rule[key] = limit;
    }
    if ((rule[low] ?? -Infinity) > (rule[high] ?? Infinity)) {
      throw new EnvError(`Schema: ${name}.${low} is greater than ${name}.${high}`);
    }
  }
  if (type === 'enum') {
    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      !values.every((value) => typeof value === 'string' && value !== '')
    ) {
      throw new EnvError(`Schema: ${name}.values must be a list of non-empty strings`);
    }
    rule.values = [...values];
  }
  if (description !== undefined) {
    if (typeof description !== 'string' || description.length > 1000) {
      throw new EnvError(`Schema: ${name}.description must be text of at most 1000 characters`);
    }
    rule.description = description;
  }
  return rule;
}

/**
 * Checks a schema given as JSON text or as an object. Error messages name variables but never
 * quote other content, in case the wrong file was passed.
 * @param {unknown} input
 * @returns {Schema}
 */
export function parseSchema(input) {
  let data = input;
  if (typeof input === 'string') {
    if (input.length > MAX_SCHEMA_LENGTH) throw new EnvError('Schema is too large');
    try {
      data = JSON.parse(input.replace(/^\uFEFF/, ''));
    } catch {
      // The engine's message quotes the source, so it is deliberately dropped.
      throw new EnvError('Schema is not valid JSON');
    }
  }
  if (!isObject(data) || !isObject(data.variables)) {
    throw new EnvError('Schema must be an object with a "variables" object');
  }
  if (Object.keys(data).some((key) => !['variables', 'allowUnknown', '$schema'].includes(key))) {
    throw new EnvError('Schema accepts only "variables", "allowUnknown" and "$schema"');
  }
  /** @type {Map<string, Rule>} */
  const variables = new Map();
  Object.entries(data.variables).forEach(([name, raw], i) => {
    if (!NAME.test(name) || name.length > MAX_NAME_LENGTH) {
      throw new EnvError(`Schema: variable ${i + 1} does not have a valid name`);
    }
    variables.set(name, parseRule(name, raw));
  });
  if (variables.size === 0) throw new EnvError('Schema declares no variables');
  return { variables, allowUnknown: flag(data, 'allowUnknown', false, 'schema') };
}
