import { parseArgs } from 'node:util';
import { TimonelError } from '../../contracts/diagnostics.js';
import { isContentDigest } from '../../compiler/digest.js';
import { inspectArtifact } from '../../integrations/helm/render.js';

export const inspectHelp = [
  'Usage: tl inspect --project <absolute-dir> --artifact <relative-dir> --digest <sha256:hex> --helm <absolute-executable> --release <name> --namespace <name> [--deny-inline-secret-data] [--json]',
  '',
  'Verify a pinned artifact, run strict Helm lint and compare two client-side renders per release mode.',
  'No cluster writes or reads, dependency acquisition or raw Helm output.',
  '  --deny-inline-secret-data  Opt in to blocking inline Secret payloads',
  '  --json                     Emit a versioned redacted JSON report',
  '  --help                     Show help without side effects',
].join('\n');

/** Thin CLI adapter for the library inspection boundary. */
export async function runInspect(argv: readonly string[]) {
  const { values, tokens } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    tokens: true,
    options: {
      project: { type: 'string' },
      artifact: { type: 'string' },
      digest: { type: 'string' },
      helm: { type: 'string' },
      release: { type: 'string' },
      namespace: { type: 'string' },
      'deny-inline-secret-data': { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind === 'option') {
      if (seen.has(token.name)) throw new TimonelError('INVALID_INPUT');
      seen.add(token.name);
    }
  }
  const { project, artifact, digest, helm, release, namespace } = values;
  if (!project || !artifact || !isContentDigest(digest) || !helm || !release || !namespace)
    throw new TimonelError('INVALID_INPUT');
  return inspectArtifact({
    project,
    artifact,
    digest,
    helmExecutable: helm,
    release,
    namespace,
    denyInlineSecretData: values['deny-inline-secret-data'] === true,
  });
}
