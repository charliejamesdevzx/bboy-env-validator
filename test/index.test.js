import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseEnv as nodeParseEnv } from 'node:util';
import {
  EnvError,
  exampleFromEnv,
  exampleFromSchema,
  parseEnv,
  parseSchema,
  validateEnv,
} from '../src/index.js';

/** @param {string} text */
const valuesOf = (text) => {
  const { entries, problems } = parseEnv(text);
  assert.deepEqual(problems, [], text);
  return Object.fromEntries(entries.map(({ key, value }) => [key, value]));
};

/** @param {string} text @param {Record<string, unknown>} variables */
const problemsOf = (text, variables) =>
  validateEnv(text, { variables }).problems.map(({ code, key, line }) => [code, key, line]);

test('agrees with the parser built into Node.js on common syntax', () => {
  const samples = [
    'A=1\nB=two words\nC=',
    'A = spaced  \n\n# comment\nB=x # note',
    'export A=1\nexport  B="q"',
    'A=\'single $B \\n\'\nB="double"',
    'A="one\\ntwo"',
    'A="one\ntwo\n"\nB=3',
    'A="# not a comment" # comment',
    'A={"json":true}',
    'A=x=y==',
    `A=$HOME \${HOME} $(id) \`id\``,
    'A=1\r\nB=2\r\n',
  ];
  for (const text of samples) assert.deepEqual(valuesOf(text), { ...nodeParseEnv(text) }, text);
});

test('handles syntax on which dotenv parsers differ as documented', () => {
  assert.deepEqual(valuesOf('A=pass#word\nB=#x\nC= #x'), { A: 'pass#word', B: '#x', C: '' });
  assert.deepEqual(valuesOf('A="q\\"q\\\\ \\t\\r\\d"'), { A: 'q"q\\ \t\r\\d' });
  assert.deepEqual(valuesOf('\uFEFFA=1'), { A: '1' });
  assert.deepEqual(valuesOf('export=1\nexported=2'), { export: '1', exported: '2' });
});

test('reports syntax problems by line', () => {
  /** @param {string} text */
  const codes = (text) => parseEnv(text).problems.map(({ code, line }) => [code, line]);
  assert.deepEqual(codes('A=1\nnonsense\n1A=2\nA-B=3\n=4'), [
    ['malformed-line', 2],
    ['malformed-line', 3],
    ['malformed-line', 4],
    ['malformed-line', 5],
  ]);
  assert.deepEqual(codes('A="x\ny" z\nB'), [
    ['trailing-characters', 1],
    ['malformed-line', 3],
  ]);
  assert.deepEqual(codes('A="x" z # comment'), [['trailing-characters', 1]]);
  assert.deepEqual(codes('A=1\nB="open\nC=2'), [['unterminated-quote', 2]]);
  assert.deepEqual(codes("B='open\nC=2'"), [['unterminated-quote', 1]]);
  assert.deepEqual(codes('A="x\\"'), [['unterminated-quote', 1]]);
  assert.deepEqual(codes('A=x\0y'), [['nul-character', 1]]);
  assert.deepEqual(parseEnv('A="1\n2\n3"\nB=4').entries[1], { key: 'B', value: '4', line: 4 });
});

test('checks each type', () => {
  /** @type {[Record<string, unknown>, string[], string[]][]} */
  const table = [
    [
      { type: 'integer', min: -2, max: 10 },
      ['-2', '0', '10'],
      ['-3', '11', '1.0', '1e1', '0x1', 'x'],
    ],
    [{ type: 'integer' }, ['9007199254740991'], ['9007199254740992', '9'.repeat(400)]],
    [
      { type: 'number', max: 1.5 },
      ['1.5', '-2', '1e-3'],
      ['1.6', '.5', '1.', 'NaN', 'Infinity', '1e999'],
    ],
    [{ type: 'boolean' }, ['true', 'false', '1', '0'], ['TRUE', 'yes', '2']],
    [{ type: 'port' }, ['1', '80', '65535'], ['0', '65536', '080', '-1', '80.0']],
    [{ type: 'port', min: 1024 }, ['1024'], ['1023']],
    [
      { type: 'url' },
      ['https://example.com/a?b=c', 'postgres://user@db:5432/app', 'http://[::1]:3000'],
      [
        'example.com',
        'https://',
        'mailto:a@example.com',
        'https:///x',
        'https://a b',
        'http://x:99999',
      ],
    ],
    [
      { type: 'email' },
      ['a@example.com', 'first.last+tag@mail.example.co.uk'],
      ['a', '@example.com', 'a@b', 'a@@example.com', 'a b@example.com', 'a@-x.com', 'a@x..com'],
    ],
    [{ type: 'enum', values: ['dev', 'prod'] }, ['dev'], ['Dev', 'de', '__proto__']],
    [{ type: 'string', minLength: 2, maxLength: 3 }, ['ab', 'abc'], ['a', 'abcd']],
    [{ type: 'url', maxLength: 12 }, ['http://a.com'], ['http://ab.com']],
  ];
  for (const [rule, good, bad] of table) {
    for (const value of good) assert.deepEqual(problemsOf(`V='${value}'`, { V: rule }), [], value);
    for (const value of bad) {
      assert.deepEqual(problemsOf(`V='${value}'`, { V: rule }), [['invalid', 'V', 1]], value);
    }
  }
});

test('reports missing, empty, unknown and duplicate variables', () => {
  const variables = {
    A: {},
    B: { required: false },
    C: { allowEmpty: true, type: 'integer' },
    D: { required: false },
  };
  assert.deepEqual(problemsOf('B=\nC=\nD=1\nD=2\nX=1\nX=2', variables), [
    ['empty', 'B', 1],
    ['duplicate', 'D', 4],
    ['unknown', 'X', 5],
    ['duplicate', 'X', 6],
    ['missing', 'A', undefined],
  ]);
  const relaxed = { variables: { A: {} }, allowUnknown: true };
  assert.deepEqual(validateEnv('A=1\nX=1', relaxed), { valid: true, problems: [] });
});

test('does not claim variables are missing after an unterminated quote', () => {
  assert.deepEqual(problemsOf('A="open\nB=1', { A: {}, B: {} }), [['unterminated-quote', 'A', 1]]);
});

test('withholds undeclared names that may be part of a pasted secret', () => {
  const pasted = 'KEY=-----BEGIN SAMPLE-----\nQUJDREVGR0hJSktMTU5PUFFS\nSENTINELTAIL=\n';
  const report = validateEnv(pasted, { variables: { KEY: {} } });
  assert.ok(!JSON.stringify(report).includes('SENTINELTAIL'));
  assert.deepEqual(
    report.problems.map(({ code, line }) => [code, line]),
    [
      ['malformed-line', 2],
      ['unknown', 3],
    ],
  );
  const mixed = validateEnv('KEY=a\nsentinelTail=', { variables: { KEY: {} } });
  assert.match(mixed.problems[0]?.message ?? '', /^line 2: a variable \(name withheld\)/);
});

test('rejects unsafe or mistaken schemas without quoting them', () => {
  const secret = 'SENTINEL-in-schema';
  const invalid = [
    secret,
    `{"${secret}`,
    'null',
    '[]',
    {},
    { variables: {} },
    { variables: { A: secret } },
    { variables: { A: { type: secret } } },
    { variables: { A: { type: 'constructor' } } },
    { variables: { A: { pattern: secret } } },
    { variables: { A: { [secret]: 1 } } },
    { variables: { [secret]: {} } },
    { variables: { A: {} }, [secret]: 1 },
    { variables: { A: { required: secret } } },
    { variables: { A: { required: null } } },
    { variables: { A: { min: 1 } } },
    { variables: { A: { type: 'integer', min: '1' } } },
    { variables: { A: { type: 'integer', min: 2, max: 1 } } },
    { variables: { A: { minLength: -1 } } },
    { variables: { A: { type: 'enum' } } },
    { variables: { A: { type: 'enum', values: [] } } },
    { variables: { A: { type: 'enum', values: [1] } } },
    { variables: { A: { description: 1 } } },
  ];
  for (const schema of invalid) {
    assert.throws(
      () => parseSchema(schema),
      (error) => error instanceof EnvError && !error.message.includes('SENTINEL'),
      JSON.stringify(schema),
    );
  }
});

test('a variable named __proto__ is ordinary data', () => {
  const schema = '{"variables":{"__proto__":{"type":"integer"}}}';
  assert.equal(validateEnv('__proto__=1', schema).valid, true);
  assert.equal(validateEnv('__proto__=x', schema).valid, false);
  assert.equal(validateEnv('A=1', schema).problems.length, 2);
  assert.equal(/** @type {any} */ ({}).type, undefined);
});

test('builds an example from a schema', () => {
  const text = exampleFromSchema({
    variables: {
      PORT: { type: 'port', min: 1024, description: 'Listen here\nEVIL=1' },
      MODE: { type: 'enum', values: ['dev', 'a\nB=2'], required: false },
      TOKEN: { secret: true, minLength: 20 },
    },
  });
  assert.equal(
    text,
    [
      '# Listen here EVIL=1\n# required; port; min 1024\nPORT=\n',
      '# optional; enum; one of: dev, a B=2\nMODE=\n',
      '# required; string; min length 20; secret\nTOKEN=\n',
    ].join('\n'),
  );
  assert.deepEqual(valuesOf(text), { PORT: '', MODE: '', TOKEN: '' });
});

test('builds an example from an env file, or refuses when names are in doubt', () => {
  const text = '# old: SENTINEL\nA=SENTINEL\nexport B="x\nSENTINEL"\nA=2 # SENTINEL\n';
  assert.equal(exampleFromEnv(text), 'A=\nB=\n');
  for (const bad of ['A=1\nSENTINEL', 'A=1\nsentinel=', 'A="SENTINEL', 'A="x" SENTINEL', '']) {
    assert.throws(
      () => exampleFromEnv(bad),
      (error) => error instanceof EnvError && !/sentinel/i.test(error.message),
    );
  }
});

test('handles large input in linear time', () => {
  const samples = [
    `A="${'\\"'.repeat(400_000)}"`,
    `A=${'#'.repeat(900_000)}`,
    `A="x"${' '.repeat(900_000)}y`,
    `${' '.repeat(900_000)}A`,
    'A=1\n'.repeat(200_000),
    'A="\n"\n'.repeat(150_000),
  ];
  const start = performance.now();
  for (const text of samples) parseEnv(text);
  assert.ok(performance.now() - start < 5000);
  assert.throws(() => parseEnv('A=1', { maxLength: 2 }), EnvError);
});
