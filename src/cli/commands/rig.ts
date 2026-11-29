import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { diagnosticReport, TimonelError } from '../../contracts/diagnostics.js';
import { isContentDigest } from '../../compiler/digest.js';
import { resolveProjectFile } from '../../compiler/filesystem.js';
import { resolveRegistry } from '../../compiler/artifact-registry.js';
import { readRigDefinition, rigChart } from '../../compiler/rig.js';
import { withOfflineImports } from '../../importer/acquisition-policy.js';

export const rigHelp = [
  'Usage: tl rig --project <absolute-dir> --entry <relative-module> --env <name> --out <relative-dir> [--offline] [--fingerprint <sha256:hex>] [--json]',
  '',
  'Compile a trusted typed project entry and register the immutable artifact locally.',
  'The registry directory must already exist. Existing artifacts are verified, not overwritten.',
  '  --entry         Explicit trusted ESM module (.ts, .mts, .js, .mjs) exporting rig(environment)',
  '  --env           Explicit environment name',
  '  --offline       Offline compiler mode (always enabled; no acquisition or Helm execution)',
  '  --fingerprint   Optional expected capability fingerprint',
  '  --json          Emit a versioned JSON report',
  '  --help          Show help without side effects',
  'Timonel imports are restricted to verified cached locks; the entry is trusted Node.js code, not a sandbox.',
].join('\n');

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

/** Adapt CLI inputs to the typed local registry; never run an implicit project entry. */
export async function runRig(argv: readonly string[]) {
  const { values, positionals, tokens } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    tokens: true,
    options: {
      project: { type: 'string' },
      entry: { type: 'string' },
      env: { type: 'string' },
      out: { type: 'string' },
      offline: { type: 'boolean' },
      fingerprint: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind === 'option') {
      if (seen.has(token.name)) invalid();
      seen.add(token.name);
    }
  }
  const { project, entry, env, out, fingerprint } = values;
  if (
    positionals.length ||
    !project ||
    !isAbsolute(project) ||
    !entry ||
    !/\.(?:ts|mts|js|mjs)$/.test(entry) ||
    !env ||
    env.length > 63 ||
    /[^a-z0-9-]/.test(env) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(env) ||
    !out ||
    (fingerprint !== undefined && !isContentDigest(fingerprint))
  )
    invalid();
  await resolveRegistry(project, out);
  const path = await resolveProjectFile(project, entry);
  const { chart, ...options } = await withOfflineImports(async () => {
    const module: unknown = await import(pathToFileURL(path).href);
    if (
      typeof module !== 'object' ||
      module === null ||
      !('rig' in module) ||
      typeof module.rig !== 'function'
    )
      invalid();
    const selected: unknown = await module.rig(env);
    return readRigDefinition(selected);
  });
  const result = await rigChart(chart, options, {
    project,
    directory: out,
    ...(fingerprint === undefined ? {} : { expectedFingerprint: fingerprint }),
  });
  return Object.freeze({
    report: diagnosticReport([]),
    digest: result.manifest.digest,
    capabilityFingerprint: result.manifest.capabilityFingerprint,
    artifactPath: result.artifactPath,
    chartPath: result.chartPath,
    reused: result.reused,
  });
}
