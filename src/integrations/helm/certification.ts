import { TimonelError } from '../../contracts/diagnostics.js';

/** Stable Helm release selected by the compiler's engine gate. */
export const HELM_VERSION = 'v4.3.2';
/** Official source revision associated with the selected release. */
export const HELM_COMMIT = '8346aaa55e7161f7c547212d0a87f01367976727';

/** Expected binary digests extracted from checksum-verified official archives. */
const binaries: Readonly<Record<string, string>> = Object.freeze({
  'darwin-arm64': 'sha256:090e6b29ce89a1eb5cbb60925d66b9c8fa43dd2f7c14bcf64f6bdc9331295e5a',
  'linux-x64': 'sha256:876242ea89b1fc07692e179d9abdc47028979fb64b20d85448e85193c8b04931',
});

/**
 * Select an explicit platform-specific release binary.
 * @throws TimonelError for unsupported platform/architecture pairs.
 */
export function certifiedBinaryDigest(platform: string, architecture: string): string {
  const digest = binaries[platform + '-' + architecture];
  if (!digest) throw new TimonelError('HELM_ENGINE_UNSUPPORTED');
  return digest;
}

/**
 * Verify the exact version, revision and clean build state reported by Helm.
 * @param output - Output of the fixed version template, not arbitrary user text.
 * @throws TimonelError for unsupported or malformed version reports.
 */
export function assertCertifiedVersion(output: string): void {
  const expected = HELM_VERSION + '|' + HELM_COMMIT + '|clean';
  if (output !== expected && output !== expected + '\n' && output !== expected + '\r\n') {
    throw new TimonelError('HELM_ENGINE_UNSUPPORTED');
  }
}

interface RequiredCommand {
  readonly args: readonly string[];
  readonly flags: readonly string[];
  readonly fragments?: readonly string[];
}

/** Read-only CLI capability probes, not lifecycle certification. */
export const REQUIRED_COMMANDS: readonly RequiredCommand[] = Object.freeze(
  [
    {
      args: ['template'],
      flags: [
        '--dry-run',
        '--kube-version',
        '--api-versions',
        '--include-crds',
        '--skip-schema-validation',
      ],
      fragments: ['--dry-run=client'],
    },
    { args: ['lint'], flags: ['--strict', '--kube-version', '--skip-schema-validation'] },
    { args: ['package'], flags: ['--destination'] },
    {
      args: ['install'],
      flags: [
        '--dry-run',
        '--server-side',
        '--wait',
        '--rollback-on-failure',
        '--skip-schema-validation',
      ],
      fragments: ['--dry-run=client', 'watcher', 'hookOnly', 'legacy'],
    },
    {
      args: ['upgrade'],
      flags: ['--dry-run', '--server-side', '--wait', '--rollback-on-failure', '--hide-secret'],
      fragments: ['"auto"', '--dry-run=client'],
    },
    { args: ['rollback'], flags: ['--dry-run', '--server-side', '--wait'], fragments: ['"auto"'] },
    { args: ['pull'], flags: ['--destination', '--verify'] },
    { args: ['dependency', 'build'], flags: ['--skip-refresh', '--verify'] },
    { args: ['registry', 'login'], flags: ['--password-stdin'] },
  ].map((command) =>
    Object.freeze({
      ...command,
      args: Object.freeze(command.args),
      flags: Object.freeze(command.flags),
      ...(command.fragments ? { fragments: Object.freeze(command.fragments) } : {}),
    }),
  ),
);

/**
 * Check actual flag declarations rather than matching mentions in examples.
 * @throws TimonelError if a required command capability is absent.
 */
export function assertRequiredHelp(command: RequiredCommand, output: string): void {
  const lines = output.split('\n');
  for (const flag of command.flags) {
    const present = lines.some((line) => {
      const declaration = line.trimStart().replace(/^-[A-Za-z],\s+/, '');
      return declaration.startsWith(flag + ' ') || declaration.startsWith(flag + '\t');
    });
    if (!present) throw new TimonelError('HELM_ENGINE_CAPABILITY_MISSING');
  }
  for (const fragment of command.fragments ?? []) {
    if (!output.includes(fragment)) throw new TimonelError('HELM_ENGINE_CAPABILITY_MISSING');
  }
}
