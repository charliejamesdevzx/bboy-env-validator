#!/usr/bin/env node
import { createReadStream, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  EnvError,
  exampleFromEnv,
  exampleFromSchema,
  MAX_INPUT_LENGTH,
  validateEnv,
} from '../src/index.js';

const HELP = `Usage: bboy-env-validator validate --schema <schema.json> [file] [--json]
       bboy-env-validator example (--schema <schema.json> | <file>) [--output <path>]

validate checks an env file, .env by default. Use - for standard input.
example writes variable names with blank values. It never overwrites a file.

  --schema <path>   JSON schema file
  --output <path>   Where example writes (default .env.example)
  --json            Print the report as JSON
  -h, --help        Show this help

Values are never printed.

Exit codes: 0 valid or written, 1 problems found, 2 usage or file error`;

/** @param {string} message @param {number} code */
function stop(message, code) {
  console.error(message);
  process.exitCode = code;
}

/** @param {unknown} error */
function codeOf(error) {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[A-Z_]+$/.test(code) ? code : 'unknown error';
}

/**
 * Failures are described by what was being read, not by path, since a secret passed as an
 * argument by mistake would otherwise be echoed.
 * @param {string} path
 * @param {string} label
 */
async function read(path, label) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of path === '-' ? process.stdin : createReadStream(path)) {
      size += chunk.length;
      if (size > MAX_INPUT_LENGTH * 4) break;
      chunks.push(chunk);
    }
  } catch (error) {
    throw new EnvError(`Cannot read the ${label} (${codeOf(error)})`);
  }
  if (size > MAX_INPUT_LENGTH * 4) throw new EnvError(`The ${label} is too large`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new EnvError(`The ${label} is not valid UTF-8`);
  }
}

function readArguments() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        schema: { type: 'string' },
        output: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch {
    return undefined;
  }
}

async function main() {
  const parsed = readArguments();
  if (!parsed) return stop(`Unrecognised or incomplete option\n\n${HELP}`, 2);
  const { values, positionals } = parsed;
  if (values.help) return console.log(HELP);
  const [command, file, ...extra] = positionals;
  const { schema, output, json } = values;

  if (command === 'validate' && schema && !output && extra.length === 0) {
    const schemaText = await read(schema, 'schema file');
    const report = validateEnv(await read(file ?? '.env', 'env file'), schemaText);
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.valid) console.log('Valid');
    else for (const { code, message } of report.problems) console.log(`${code}: ${message}`);
    process.exitCode = report.valid ? 0 : 1;
    return;
  }

  if (command === 'example' && !json && extra.length === 0 && Boolean(schema) !== Boolean(file)) {
    const text = schema
      ? exampleFromSchema(await read(schema, 'schema file'))
      : exampleFromEnv(await read(file ?? '-', 'env file'));
    try {
      // "wx" fails if the path exists in any form, including as a dangling symbolic link.
      writeFileSync(output ?? '.env.example', text, { flag: 'wx' });
    } catch (error) {
      const code = codeOf(error);
      return stop(
        code === 'EEXIST'
          ? 'The output file already exists and was left unchanged'
          : `Cannot write the output file (${code})`,
        2,
      );
    }
    return console.log('Wrote the example file');
  }
  return stop(HELP, 2);
}

try {
  await main();
} catch (error) {
  stop(`Error: ${error instanceof EnvError ? error.message : 'unexpected failure'}`, 2);
}
