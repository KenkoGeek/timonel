import { parseArgs } from 'node:util';
import { scaffoldProject } from '../../compiler/scaffold.js';
import { diagnosticReport, TimonelError } from '../../contracts/diagnostics.js';

export const embarkHelp = [
  'Usage: tl embark <name> --directory <absolute-new-directory> [--json]',
  '',
  'Create a typed Voyage skeleton in a new directory with an existing parent.',
  'No overwrite, dependency installation, network access or Helm execution.',
  '',
  '  --directory <path>  Explicit absolute destination (must not exist)',
  '  --json              Emit a versioned JSON report',
  '  --help              Show help without side effects',
].join('\n');

/** Adapt explicit CLI arguments to the local scaffold operation. */
export async function runEmbark(argv: readonly string[]) {
  const { values, positionals, tokens } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: true,
    tokens: true,
    options: { directory: { type: 'string' }, json: { type: 'boolean' } },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind === 'option') {
      if (seen.has(token.name)) throw new TimonelError('INVALID_INPUT');
      seen.add(token.name);
    }
  }
  const name = positionals[0];
  if (positionals.length !== 1 || name === undefined || values.directory === undefined)
    throw new TimonelError('INVALID_INPUT');
  const project = await scaffoldProject(name, values.directory);
  return Object.freeze({ report: diagnosticReport([]), ...project });
}
