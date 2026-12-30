import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TYPES, validateEnv } from '../src/index.js';

const CLI = fileURLToPath(new URL('../bin/cli.js', import.meta.url));
const SENTINEL = 'SENTINELvalue';
const dir = mkdtempSync(join(tmpdir(), 'env-validator-'));
after(() => rmSync(dir, { recursive: true }));

/** @param {string} name @param {string | Buffer | object} content */
const file = (name, content) => {
  const path = join(dir, name);
  const raw = typeof content === 'string' || Buffer.isBuffer(content);
  writeFileSync(path, raw ? content : JSON.stringify(content));
  return path;
};

/** @param {string[]} args @param {string} [input] */
const run = (args, input = '') =>
  spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: 'utf8',
    cwd: dir,
    timeout: 10_000,
  });

const schema = file('schema.json', {
  variables: {
    PORT: { type: 'port' },
    TOKEN: { secret: true, minLength: 20 },
  },
});

test('validates a file or standard input', () => {
  const text = `PORT=80\nTOKEN=${'x'.repeat(20)}\n`;
  const good = run(['validate', '--schema', schema, file('good.env', text)]);
  assert.deepEqual([good.stdout, good.status], ['Valid\n', 0]);
  file('.env', text);
  assert.equal(run(['validate', '--schema', schema]).status, 0);
  const bad = run(['validate', '--schema', schema, '-'], 'PORT=x\nTOKEN=short');
  assert.equal(bad.status, 1);
  assert.equal(
    bad.stdout,
    'invalid: line 1: PORT must be a port from 1 to 65535\n' +
      'invalid: line 2: TOKEN must have at least 20 characters\n',
  );
});

test('never prints a value, whatever goes wrong', () => {
  const S = SENTINEL;
  const texts = [
    `PORT=${S}\nTOKEN=${S}`,
    `PORT="${S}"\nTOKEN='${S}'`,
    S,
    `${S}=`,
    `${S}=${S}`,
    `PORT ${S}`,
    `PORT: ${S}`,
    `PORT="${S}`,
    `PORT='${S}`,
    `PORT="80" ${S}`,
    `PORT="80\n${S}"\n${S}`,
    `PORT=80\nPORT=${S}\nEXTRA=${S}\nEXTRA=${S}`,
    `TOKEN=-----BEGIN-----\n${S}\n${S}=\n${S}==`,
    `TOKEN=a\n${S}=\n`,
    `# ${S}\nPORT= # ${S}`,
    `PORT=\0${S}`,
    `export ${S}`,
    `export TOKEN ${S}`,
    `PORT=https://user:${S}@example.com`,
    `\u001b[31m${S}`,
  ];
  // Strings are covered below, since almost any text is a valid one.
  const types = ['integer', 'number', 'boolean', 'url', 'email', 'port', 'enum'];
  const schemas = types.map((type) =>
    file(`${type}.json`, {
      variables: {
        PORT: { type, ...(type === 'enum' && { values: ['a'] }) },
        TOKEN: { type, secret: true, ...(type === 'enum' && { values: ['a'] }) },
      },
    }),
  );
  /** @param {string[]} args @param {string} [input] */
  const check = (args, input) => {
    const { stdout, stderr, status } = run(args, input);
    assert.ok(!(stdout + stderr).includes(S), `${args} with ${input}: ${stdout}${stderr}`);
    return status;
  };
  for (const [i, text] of texts.entries()) {
    const path = schemas[i % schemas.length] ?? '';
    assert.equal(check(['validate', '--schema', path, '-'], text), 1, text);
    assert.equal(check(['validate', '--schema', path, '-', '--json'], text), 1, text);
    check(['example', '-', '--output', `out-${i}`], text);
    if (existsSync(join(dir, `out-${i}`))) {
      assert.ok(!readFileSync(join(dir, `out-${i}`), 'utf8').includes(S), text);
    }
  }

  for (const text of texts) {
    for (const type of TYPES) {
      const rule = { type, ...(type === 'enum' && { values: ['a'] }) };
      const report = validateEnv(text, { variables: { PORT: rule, TOKEN: rule } });
      assert.ok(!JSON.stringify(report).includes(S), `${type}: ${text}`);
    }
  }

  const env = file('secret.env', `TOKEN=${S}`);
  const invalidUtf8 = file('latin1.env', Buffer.from(`TOKEN=${S}\xff`, 'latin1'));
  const failures = [
    ['validate', '--schema', env, env],
    ['validate', '--schema', file('credentials.json', { password: S }), env],
    ['validate', '--schema', file('odd.json', { variables: { [`${S} `]: S } }), env],
    ['validate', '--schema', schema, invalidUtf8],
    ['validate', '--schema', schema, S],
    ['validate', '--schema', S, env],
    ['validate', '--schema', schema, env, S],
    ['validate', `--${S}`],
    ['validate', `--json=${S}`],
    [S],
    ['example', S],
    ['example', env, '--output', `${S}/none`],
    ['example', '--schema', env],
  ];
  for (const args of failures) assert.equal(check(args), 2, String(args));
});

test('writes an example but never overwrites', () => {
  const made = run(['example', '--schema', schema]);
  assert.equal(made.status, 0);
  const path = join(dir, '.env.example');
  assert.match(readFileSync(path, 'utf8'), /^PORT=$/m);

  writeFileSync(path, 'mine');
  assert.equal(run(['example', '--schema', schema]).status, 2);
  assert.equal(readFileSync(path, 'utf8'), 'mine');

  symlinkSync(join(dir, 'target'), join(dir, 'link'));
  assert.equal(run(['example', '--schema', schema, '--output', 'link']).status, 2);
  assert.equal(existsSync(join(dir, 'target')), false);
  mkdirSync(join(dir, 'folder'));
  assert.equal(run(['example', '--schema', schema, '--output', 'folder']).status, 2);

  const source = file('source.env', 'A=1\nB=2');
  assert.equal(run(['example', source, '--output', 'from-env']).status, 0);
  assert.equal(readFileSync(join(dir, 'from-env'), 'utf8'), 'A=\nB=\n');
});

test('rejects unclear usage', () => {
  for (const args of [
    [],
    ['validate'],
    ['example'],
    ['example', '--schema', schema, 'x.env'],
    ['validate', '--schema', schema, '--output', 'x'],
    ['example', '--schema', schema, '--json'],
  ]) {
    assert.equal(run(args).status, 2, String(args));
  }
  assert.equal(run(['--help']).status, 0);
});
