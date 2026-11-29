import { lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import {
  diagnosticReport,
  TimonelError,
  type DiagnosticReport,
} from '../../contracts/diagnostics.js';
import { isContentDigest, type ContentDigest } from '../../compiler/digest.js';
import { resolveProjectFile, writeAtomicFile } from '../../compiler/filesystem.js';
import {
  importChart,
  generateTypes,
  type CachedChartSource,
  type ImportChartOptions,
} from '../../importer/index.js';
import { readBoundedFile } from '../../importer/local.js';
import { snapshotSource, type ChartSource } from '../../importer/source.js';
import type { AcquisitionCredentials } from '../../integrations/helm/transport.js';
import { readSchemaDocument, MAX_SCHEMA_BYTES } from '../../type-system/schema-document.js';
import type { UnknownRegion, SchemaData } from '../../type-system/schema-model.js';
import type { ValuesValidationReport } from '../../type-system/validation-model.js';

export const boardHelp = [
  'Usage: tl board <source> --project <absolute-dir> --cache <absolute-dir> --out <relative-stem>',
  '',
  'Sources: project-relative local chart, HTTPS repository URL, OCI reference, or lock digest.',
  'Options:',
  '  --helm <absolute-path>   Certified Helm binary (fresh acquisition only)',
  '  --name <chart>           Required for HTTPS repository sources',
  '  --version <selector>    Exact version or supported SemVer range',
  '  --digest <sha256:hex>    Archive digest',
  '  --manifest-digest <sha256:hex>  OCI manifest digest',
  '  --network               Authorize HTTPS/OCI discovery and acquisition',
  '  --offline               Replay a cached lock digest without Helm or network',
  '  --token-env <variable>   Read a pre-issued bearer token from the environment',
  '  --username-env <variable> --password-env <variable>  Read Basic credentials',
  '  --ca-file <relative-path>  Explicit private CA bundle',
  '  --values <relative-json> Validate explicit values before writing output',
  '  --json                  Emit a versioned JSON report',
  '  --help                  Show help without side effects',
  '',
  'Writes <out>.d.ts and <out>.lock.json without overwriting existing files.',
].join('\n');

interface BoardResult {
  readonly report: DiagnosticReport;
  readonly lockDigest?: ContentDigest;
  readonly declarationDigest?: ContentDigest;
  readonly unknownRegions?: readonly UnknownRegion[];
  readonly validation?: ValuesValidationReport;
  readonly files?: readonly string[];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}
function required(value: string | undefined): string {
  if (typeof value !== 'string' || !value || value.startsWith('--')) invalid();
  return value;
}
function absolute(value: string | undefined): string {
  const path = required(value);
  if (!isAbsolute(path)) invalid();
  return path;
}
function digest(value: string | undefined): ContentDigest | undefined {
  if (value === undefined) return undefined;
  if (!isContentDigest(value)) invalid();
  return value;
}
function environmentSecret(name: string | undefined, env: NodeJS.ProcessEnv): string {
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) invalid();
  const value = env[name];
  if (!value) invalid();
  return value;
}
async function ensureAbsent(root: string, path: string): Promise<void> {
  const target = await resolveProjectFile(root, path);
  try {
    await lstat(target);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')
      return;
    throw error;
  }
  throw new TimonelError('BLOCKING_FINDING');
}

/** Run the board command through the library; no implicit network or overwrite. */
export async function runBoard(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<BoardResult> {
  const { values, positionals, tokens } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: true,
    tokens: true,
    options: {
      project: { type: 'string' },
      cache: { type: 'string' },
      out: { type: 'string' },
      helm: { type: 'string' },
      name: { type: 'string' },
      version: { type: 'string' },
      digest: { type: 'string' },
      'manifest-digest': { type: 'string' },
      network: { type: 'boolean' },
      offline: { type: 'boolean' },
      'token-env': { type: 'string' },
      'username-env': { type: 'string' },
      'password-env': { type: 'string' },
      'ca-file': { type: 'string' },
      values: { type: 'string' },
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
  if (positionals.length !== 1) invalid();
  const ref = required(positionals[0]);
  const project = absolute(values.project);
  const cacheRoot = absolute(values.cache);
  const stem = required(values.out);
  const declarationPath = stem + '.d.ts';
  const lockPath = stem + '.lock.json';
  const archiveDigest = digest(values.digest);
  const manifestDigest = digest(values['manifest-digest']);
  const pin = archiveDigest === undefined ? {} : { digest: archiveDigest };
  const auth =
    values['token-env'] !== undefined ||
    values['username-env'] !== undefined ||
    values['password-env'] !== undefined;
  let source: ChartSource | CachedChartSource;
  let options: ImportChartOptions;
  if (values.offline === true) {
    if (
      !isContentDigest(ref) ||
      values.network ||
      values.helm !== undefined ||
      values.name !== undefined ||
      values.version !== undefined ||
      archiveDigest !== undefined ||
      manifestDigest !== undefined ||
      auth ||
      values['ca-file'] !== undefined
    )
      invalid();
    source = { kind: 'cached', lockDigest: ref };
    options = { cacheRoot };
  } else if (ref.startsWith('https://') || ref.startsWith('oci://')) {
    if (values.network !== true) throw new TimonelError('CHART_NETWORK_NOT_AUTHORIZED');
    if (ref.startsWith('https://')) {
      if (manifestDigest !== undefined) invalid();
      source = {
        kind: 'repository',
        repository: ref,
        name: required(values.name),
        version: required(values.version),
        ...pin,
      };
    } else {
      if (values.name !== undefined) invalid();
      source =
        values.version !== undefined
          ? {
              kind: 'oci',
              reference: ref,
              version: values.version,
              ...pin,
              ...(manifestDigest === undefined ? {} : { manifestDigest }),
            }
          : { kind: 'oci', reference: ref, manifestDigest: manifestDigest ?? invalid(), ...pin };
    }
    const checked = snapshotSource(source);
    if (checked.kind === 'local') invalid();
    source = checked;
    const origin = new URL(
      checked.kind === 'repository'
        ? checked.repository
        : checked.reference.replace(/^oci:/, 'https:'),
    ).origin;
    let credentials: AcquisitionCredentials | undefined;
    if (values['token-env'] !== undefined) {
      if (values['username-env'] !== undefined || values['password-env'] !== undefined) invalid();
      credentials = { origin, token: environmentSecret(values['token-env'], env) };
    } else if (auth) {
      credentials = {
        origin,
        username: environmentSecret(values['username-env'], env),
        password: environmentSecret(values['password-env'], env),
      };
    }
    const ca =
      values['ca-file'] === undefined
        ? undefined
        : new TextDecoder('utf-8', { fatal: true }).decode(
            await readBoundedFile(await resolveProjectFile(project, values['ca-file']), 64 * 1024),
          );
    options = {
      cacheRoot,
      helmExecutable: absolute(values.helm),
      remote: {
        allowNetwork: true,
        ...(credentials === undefined ? {} : { credentials }),
        ...(ca === undefined ? {} : { ca }),
      },
    };
  } else {
    if (
      values.network ||
      values.name !== undefined ||
      manifestDigest !== undefined ||
      auth ||
      values['ca-file'] !== undefined
    )
      invalid();
    source = {
      kind: 'local',
      path: ref,
      ...pin,
      ...(values.version === undefined ? {} : { version: values.version }),
    };
    options = { cacheRoot, projectRoot: project, helmExecutable: absolute(values.helm) };
  }
  // Validate both destinations and values before acquisition/cache mutations.
  await ensureAbsent(project, declarationPath);
  await ensureAbsent(project, lockPath);
  let data: SchemaData | undefined;
  if (values.values !== undefined) {
    const bytes = await readBoundedFile(
      await resolveProjectFile(project, values.values),
      MAX_SCHEMA_BYTES,
    );
    try {
      data = readSchemaDocument(bytes).data;
    } catch (error) {
      if (error instanceof TimonelError && error.diagnostic.code === 'VALUE_SCHEMA_LIMIT')
        throw new TimonelError('VALUE_VALIDATION_LIMIT');
      throw new TimonelError('VALUE_VALIDATION_INPUT');
    }
  }
  const imported = await importChart(source, options);
  const generated = generateTypes(imported);
  const validation = data === undefined ? undefined : await imported.validate(data);
  const report = diagnosticReport([
    ...imported.report.diagnostics.map((item) => item.code),
    ...(validation?.diagnostics.map((item) => item.code) ?? []),
  ]);
  const result = {
    report,
    lockDigest: imported.lock.digest,
    declarationDigest: generated.digest,
    unknownRegions: generated.unknownRegions,
    ...(validation === undefined ? {} : { validation }),
  };
  if (validation !== undefined && !validation.valid) return Object.freeze(result);
  // Each publication is exclusive and atomic. The lock is the final marker.
  await writeAtomicFile(project, declarationPath, generated.declaration);
  await writeAtomicFile(project, lockPath, imported.lock.serialize());
  return Object.freeze({ ...result, files: Object.freeze([declarationPath, lockPath]) });
}
