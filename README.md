# bboy-env-validator

Check a `.env` file against a schema: missing, empty, invalid, unknown and duplicate variables, and malformed lines. Everything runs locally and there are no runtime dependencies.

Reports never contain a value from the file, whether or not the variable is marked secret, so they can go into build logs. Variable names and line numbers are shown.

## Install

Requires Node.js 22 or later.

```bash
npm install --global github:charliejamesdevzx/bboy-env-validator#v1.0.0
```

## Command line

```bash
bboy-env-validator validate --schema env.schema.json
bboy-env-validator validate --schema env.schema.json production.env --json
bboy-env-validator example --schema env.schema.json
```

`validate` reads `.env` unless you name another file, or `-` for standard input. With the schema below and this file:

```text
PORT=80
NODE_ENV=staging
SESSION_KEY=too-short
PORT=3000
DEBUG=1
not a setting
```

it prints:

```text
invalid: line 1: PORT must be at least 1024
invalid: line 2: NODE_ENV must be one of the values in the schema
invalid: line 3: SESSION_KEY must have at least 32 characters
duplicate: line 4: PORT is already set on line 1
unknown: line 5: a variable (name withheld) is not in the schema
malformed-line: line 6: is not a KEY=value line
missing: DATABASE_URL is required but not set
```

Line 5 is not named because the file has a syntax error, so an undeclared "name" could really be part of a secret pasted over several lines. Undeclared names are also withheld when they are not in capitals or are longer than 64 characters.

`example` writes `.env.example`, or the file given with `--output`, with every value blank. It can start from a schema or from an existing env file (`bboy-env-validator example .env`), where comments are dropped and any doubtful line is refused. It never overwrites a file.

Exit codes are `0` for a valid file or a written example, `1` when problems are found, and `2` for a usage, schema or file error.

## Schema

```json
{
  "variables": {
    "PORT": { "type": "port", "min": 1024, "description": "Port the server listens on" },
    "NODE_ENV": { "type": "enum", "values": ["development", "production"] },
    "DATABASE_URL": { "type": "url", "secret": true },
    "SESSION_KEY": { "secret": true, "minLength": 32 },
    "LOG_FILE": { "required": false, "allowEmpty": true }
  }
}
```

| Property                 | Meaning                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------ |
| `type`                   | `string` (default), `integer`, `number`, `boolean`, `url`, `email`, `port` or `enum` |
| `required`               | Whether the variable must be set (default `true`)                                    |
| `allowEmpty`             | Accept an empty value without checking its type (default `false`)                    |
| `min`, `max`             | Range for `integer`, `number` and `port`                                             |
| `minLength`, `maxLength` | Length for `string`, `url` and `email`                                               |
| `values`                 | Accepted values for `enum`                                                           |
| `secret`                 | Marks the variable in JSON reports and examples. Values are hidden either way        |
| `description`            | Comment for the generated example                                                    |

Set `"allowUnknown": true` next to `variables` to accept undeclared variables. Unsupported properties are errors. Regular expressions are not supported, because a slow one could hang the check.

A `boolean` is `true`, `false`, `1` or `0`. A `url` needs a scheme and host, so `postgres://db/app` is accepted. The `email` check covers ordinary addresses, not every form the standards allow.

## File syntax

`KEY=value`, an optional `export`, `#` comments, single quotes on one line, and double quotes that may span lines and understand `\n`, `\r`, `\t`, `\"` and `\\`. Nothing is expanded or executed: `$HOME` and `$(command)` are plain text.

Dotenv parsers disagree on details. Here a `#` starts a comment in an unquoted value only after a space or tab, so `pass#word` is kept whole, while some parsers cut it to `pass`. Backticks are not quotes. Quote a value if in doubt.

## Library

```js
import { exampleFromEnv, exampleFromSchema, parseEnv, validateEnv } from 'bboy-env-validator';

validateEnv('PORT=x', { variables: { PORT: { type: 'port' } } });
// { valid: false, problems: [{ code: 'invalid', message: 'line 1: PORT must be …', line: 1, key: 'PORT' }] }
```

`parseEnv` returns the real values in `entries`, so do not log its result.

## Limits and security

- Files are limited to 1 million characters.
- A passing check means the values have the right form, not that a password is strong or a key works.
- Reports do reveal something: variable names, line numbers, and which rule a value broke.
- If part of a secret alone on a line looks exactly like an ordinary capitalised `NAME=`, and the file has no syntax error, it is reported as an unknown variable by name. `example <file>` would likewise write it as a name, so review the result before committing it.
- After a quote that is never closed, the rest of the file is not checked.

See [SECURITY.md](SECURITY.md) to report a vulnerability and [CONTRIBUTING.md](CONTRIBUTING.md) to contribute.

## License

[MIT](LICENSE)
