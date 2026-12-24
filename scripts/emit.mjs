import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import prettier from 'prettier';

export const REPO = resolve(import.meta.dirname, '..');
const check = process.argv.includes('--check');

/** Writes one generated file, or with `--check` fails when the committed one is out of date, which is how CI runs it. */
export async function emit(path, source) {
  const file = join(REPO, path);
  // Python arrives in ruff's own layout: prettier does not know the language.
  const text = path.endsWith('.py')
    ? source
    : await prettier.format(source, {
        ...(await prettier.resolveConfig(file)),
        filepath: file,
      });
  if (!check) {
    writeFileSync(file, text);
  } else if (readFileSync(file, 'utf8') !== text) {
    console.error(`${file} is out of date: run \`npm run types\` and commit it.`);
    process.exitCode = 1;
  }
}
