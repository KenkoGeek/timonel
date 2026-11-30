import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { types } from 'node:util';
import { admitArtifact } from '../../compiler/artifact-admission.js';
import { digestCanonical, isContentDigest, type ContentDigest } from '../../compiler/digest.js';
import {
  diagnosticReport,
  TimonelError,
  type DiagnosticCode,
  type DiagnosticReport,
} from '../../contracts/diagnostics.js';
import { evaluateRenderedPolicy, type PolicyReport } from '../../policy/index.js';
import { HelmEngine } from './engine.js';

/** Explicit local inspection of a registered artifact, never a release mutation. */
export interface InspectOptions {
  /** Absolute caller-controlled project directory. */
  readonly project: string;
  /** Project-relative registered artifact directory (hexadecimal digest leaf). */
  readonly artifact: string;
  /** Expected artifact SHA-256, obtained separately from a trusted build. */
  readonly digest: ContentDigest;
  /** Absolute path to a certified Helm executable. */
  readonly helmExecutable: string;
  /** Explicit Helm release name for client-only rendering. */
  readonly release: string;
  /** Explicit namespace for client-only rendering. */
  readonly namespace: string;
  /** Opt in to rejecting inline core Secret payloads. */
  readonly denyInlineSecretData?: boolean;
}

/** Two observed render samples for one simulated release mode. */
export interface InspectRenderResult {
  /** Simulated release mode. */
  readonly mode: 'install' | 'upgrade';
  /** True only when the two observed output digests match. */
  readonly samplesMatch: boolean;
  /** Redacted policy report for each observed sample. */
  readonly samples: readonly PolicyReport[];
}

/** Versioned inspection result; no raw Helm output, rendered resources or credentials. */
export interface InspectReport {
  /** Report format version. */
  readonly schemaVersion: 1;
  /** Combined catalog diagnostics and exit code. */
  readonly report: DiagnosticReport;
  /** Verified artifact digest. */
  readonly artifactDigest: ContentDigest;
  /** Verified explicit capability profile fingerprint. */
  readonly capabilityFingerprint: ContentDigest;
  /** Digest of explicit simulated release and namespace, without exposing their names. */
  readonly contextFingerprint: ContentDigest;
  /** Certified Helm version. */
  readonly helmVersion: string;
  /** Whether strict Helm lint completed successfully. */
  readonly lint: 'pass' | 'failed';
  /** Render observations; empty if lint fails. */
  readonly renders: readonly InspectRenderResult[];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function name(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    !/[^a-z0-9-]/.test(value) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
  );
}

function snapshot(options: InspectOptions): InspectOptions {
  if (
    typeof options !== 'object' ||
    options === null ||
    types.isProxy(options) ||
    (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)
  )
    invalid();
  const allowed = [
    'project',
    'artifact',
    'digest',
    'helmExecutable',
    'release',
    'namespace',
    'denyInlineSecretData',
  ];
  const entries: [string, unknown][] = [];
  for (const key of Reflect.ownKeys(options)) {
    if (typeof key !== 'string' || !allowed.includes(key)) invalid();
    const slot = Object.getOwnPropertyDescriptor(options, key);
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
    entries.push([key, slot.value]);
  }
  const data: Record<string, unknown> = Object.fromEntries(entries);
  const { project, artifact, digest, helmExecutable, release, namespace, denyInlineSecretData } =
    data;
  if (
    typeof project !== 'string' ||
    !isAbsolute(project) ||
    project.includes('\0') ||
    typeof artifact !== 'string' ||
    !isContentDigest(digest) ||
    typeof helmExecutable !== 'string' ||
    !isAbsolute(helmExecutable) ||
    helmExecutable.includes('\0') ||
    !name(release, 53) ||
    !name(namespace, 63) ||
    (denyInlineSecretData !== undefined && typeof denyInlineSecretData !== 'boolean')
  )
    invalid();
  return Object.freeze({
    project,
    artifact,
    digest,
    helmExecutable,
    release,
    namespace,
    ...(denyInlineSecretData === undefined ? {} : { denyInlineSecretData }),
  });
}

function code(error: unknown): DiagnosticCode {
  return error instanceof TimonelError ? error.diagnostic.code : 'OPERATION_FAILED';
}

/**
 * Verify and inspect a pinned registered artifact with certified Helm 4.
 * @param options - Explicit artifact, engine, simulated release and policy selection.
 * @returns Redacted versioned report with strict lint and repeated client renders.
 * @throws TimonelError for invalid input, failed admission, engine verification or cleanup.
 * @remarks No project module execution, cluster access, dependency updates, DNS
 * opt-in, plugins, post-renderer or installation. Repeated identical samples
 * are evidence only, not a proof of deterministic templates. Helm runs on a
 * private snapshot and isolated configuration; this is not an OS network sandbox.
 */
export async function inspectArtifact(options: InspectOptions): Promise<InspectReport> {
  const input = snapshot(options);
  let staging: string;
  try {
    staging = await mkdtemp(join(tmpdir(), 'timonel-inspect-'));
  } catch {
    throw new TimonelError('OPERATION_FAILED');
  }
  let result: InspectReport;
  try {
    result = await inspectStaged(input, staging);
  } catch (error) {
    await cleanup(staging);
    throw new TimonelError(code(error));
  }
  await cleanup(staging);
  return result;
}

async function cleanup(staging: string): Promise<void> {
  try {
    await rm(staging, { recursive: true, force: true });
  } catch {
    throw new TimonelError('INCOMPLETE_EVIDENCE');
  }
}

async function inspectStaged(input: InspectOptions, staging: string): Promise<InspectReport> {
  const { manifest, capabilities } = await admitArtifact(
    input.project,
    input.artifact,
    input.digest,
    staging,
  );
  const engine = await HelmEngine.verify(input.helmExecutable);
  const env = {
    HOME: staging,
    USERPROFILE: staging,
    XDG_CACHE_HOME: join(staging, 'cache'),
    XDG_CONFIG_HOME: join(staging, 'config'),
    XDG_DATA_HOME: join(staging, 'data'),
    HELM_CACHE_HOME: join(staging, 'helm-cache'),
    HELM_CONFIG_HOME: join(staging, 'helm-config'),
    HELM_DATA_HOME: join(staging, 'helm-data'),
    HELM_PLUGINS: join(staging, 'plugins'),
    HELM_NO_PLUGINS: '1',
    KUBECONFIG: join(staging, 'no-kubeconfig'),
  };
  const chart = join(staging, 'chart');
  const run = (args: readonly string[]) =>
    engine.run({ args: [...args, '--color=never'], env, cwd: staging });
  const codes: DiagnosticCode[] = [];
  let lint: InspectReport['lint'] = 'failed';
  const renders: InspectRenderResult[] = [];
  try {
    await run([
      'lint',
      chart,
      '--strict',
      '--with-subcharts',
      '--kube-version',
      capabilities.kubeVersion,
      '--namespace',
      input.namespace,
    ]);
    lint = 'pass';
  } catch (error) {
    codes.push(code(error), 'INSPECT_LINT_FAILED');
  }
  if (lint === 'pass') {
    for (const mode of ['install', 'upgrade'] as const) {
      const samples: PolicyReport[] = [];
      for (let index = 0; index < 2; index++) {
        try {
          const output = await run([
            'template',
            input.release,
            chart,
            '--dry-run=client',
            '--include-crds',
            '--namespace',
            input.namespace,
            ...capabilities.templateArgs(),
            ...(mode === 'upgrade' ? ['--is-upgrade'] : []),
          ]);
          const report = evaluateRenderedPolicy(
            {
              artifactDigest: manifest.digest,
              capabilityFingerprint: capabilities.fingerprint,
              renderedYaml: output.stdout,
            },
            { denyInlineSecretData: input.denyInlineSecretData === true },
          );
          samples.push(report);
          codes.push(...report.report.diagnostics.map((item) => item.code));
        } catch (error) {
          codes.push(code(error), 'INSPECT_RENDER_FAILED');
          break;
        }
      }
      const samplesMatch =
        samples.length === 2 && samples[0]?.renderDigest === samples[1]?.renderDigest;
      if (samples.length === 2 && !samplesMatch) codes.push('INSPECT_RENDER_NONDETERMINISTIC');
      renders.push(Object.freeze({ mode, samplesMatch, samples: Object.freeze(samples) }));
    }
  }
  return Object.freeze({
    schemaVersion: 1,
    report: diagnosticReport([...new Set(codes)]),
    artifactDigest: manifest.digest,
    capabilityFingerprint: capabilities.fingerprint,
    contextFingerprint: digestCanonical({
      schemaVersion: 1,
      release: input.release,
      namespace: input.namespace,
    }),
    helmVersion: engine.version,
    lint,
    renders: Object.freeze(renders),
  });
}
