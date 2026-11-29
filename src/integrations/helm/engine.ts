import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { TimonelError } from '../../contracts/diagnostics.js';
import {
  assertCertifiedVersion,
  assertRequiredHelp,
  certifiedBinaryDigest,
  HELM_VERSION,
  REQUIRED_COMMANDS,
} from './certification.js';
import { executeProcess, type ProcessOutput, type ProcessRequest } from './process.js';

const CONSTRUCTION = Symbol('certified-engine');
const MAX_BINARY_BYTES = 128 * 1024 * 1024;

async function verifyBinary(executable: string, expected: string): Promise<void> {
  try {
    const before = await lstat(executable, { bigint: true });
    if (!before.isFile() || before.size <= 0n || before.size > BigInt(MAX_BINARY_BYTES)) {
      throw new TimonelError('HELM_ENGINE_INTEGRITY_FAILED');
    }
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(executable)) {
      if (!Buffer.isBuffer(chunk)) throw new TimonelError('HELM_ENGINE_INTEGRITY_FAILED');
      bytes += chunk.length;
      if (bytes > MAX_BINARY_BYTES) throw new TimonelError('HELM_ENGINE_INTEGRITY_FAILED');
      hash.update(chunk);
    }
    const after = await lstat(executable, { bigint: true });
    if (
      !after.isFile() ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      BigInt(bytes) !== before.size ||
      'sha256:' + hash.digest('hex') !== expected
    )
      throw new TimonelError('HELM_ENGINE_INTEGRITY_FAILED');
  } catch (error) {
    if (error instanceof TimonelError) throw error;
    throw new TimonelError('HELM_ENGINE_INTEGRITY_FAILED');
  }
}

/** Internal request from a trusted operation adapter; the executable is never caller-selected here. */
export type HelmOperation = Omit<ProcessRequest, 'executable'>;

/**
 * Verified Helm execution boundary. Only exact pinned release binaries are admitted.
 * @remarks Internal operation adapters must separately authorize cluster access,
 * post-renderer usage and network operations. The adapter must supply trusted
 * arguments and environment, including loader and executable search settings.
 * Plugins are disabled. This gate is not a sandbox.
 * The executable and its parent directories must be controlled by the caller;
 * a hostile concurrent replacement between verification and spawn is outside
 * the guarantees of Node's path-based execution API.
 */
export class HelmEngine {
  readonly #executable: string;
  readonly #digest: string;

  private constructor(token: typeof CONSTRUCTION, executable: string, digest: string) {
    if (token !== CONSTRUCTION) throw new TimonelError('INVALID_INPUT');
    this.#executable = executable;
    this.#digest = digest;
    Object.freeze(this);
  }

  /** The certified stable Helm version. */
  get version(): string {
    return HELM_VERSION;
  }

  /**
   * Verify binary integrity before execution and probe version and required CLI flags.
   * @param executable - Absolute path to a trusted official Helm binary.
   * @returns A verified engine; unsupported binaries are never executed.
   * @throws TimonelError if integrity, version or capabilities cannot be confirmed.
   */
  static async verify(executable: string): Promise<HelmEngine> {
    if (typeof executable !== 'string' || !isAbsolute(executable) || executable.includes('\0')) {
      throw new TimonelError('INVALID_INPUT');
    }
    const expected = certifiedBinaryDigest(process.platform, process.arch);
    let canonical: string;
    try {
      const stats = await lstat(executable);
      if (!stats.isFile()) throw new TimonelError('HELM_ENGINE_INTEGRITY_FAILED');
      canonical = await realpath(executable);
    } catch {
      throw new TimonelError('HELM_ENGINE_INTEGRITY_FAILED');
    }
    await verifyBinary(canonical, expected);

    let home: string;
    try {
      home = await mkdtemp(join(tmpdir(), 'timonel-helm-engine-'));
    } catch {
      throw new TimonelError('OPERATION_FAILED');
    }
    const env = {
      HOME: home,
      USERPROFILE: home,
      XDG_CACHE_HOME: join(home, 'cache'),
      XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'),
      HELM_CACHE_HOME: join(home, 'helm-cache'),
      HELM_CONFIG_HOME: join(home, 'helm-config'),
      HELM_DATA_HOME: join(home, 'helm-data'),
      HELM_PLUGINS: join(home, 'plugins'),
      KUBECONFIG: join(home, 'no-kubeconfig'),
      HELM_NO_PLUGINS: '1',
    };
    const probe = async (args: readonly string[]): Promise<ProcessOutput> => {
      await verifyBinary(canonical, expected);
      return executeProcess({
        executable: canonical,
        args: [...args, '--color=never'],
        env,
        cwd: home,
        timeoutMs: 10_000,
        maxBufferBytes: 1024 * 1024,
      });
    };
    let failure: TimonelError | undefined;
    try {
      assertCertifiedVersion(
        (await probe(['version', '--template', '{{.Version}}|{{.GitCommit}}|{{.GitTreeState}}']))
          .stdout,
      );
      for (const command of REQUIRED_COMMANDS) {
        assertRequiredHelp(command, (await probe([...command.args, '--help'])).stdout);
      }
    } catch (error) {
      failure = error instanceof TimonelError ? error : new TimonelError('OPERATION_FAILED');
    }
    try {
      await rm(home, { recursive: true, force: true });
    } catch {
      throw new TimonelError(
        'INCOMPLETE_EVIDENCE',
        failure === undefined ? {} : { cause: failure },
      );
    }
    if (failure) throw failure;
    await verifyBinary(canonical, expected);
    return new HelmEngine(CONSTRUCTION, canonical, expected);
  }

  /**
   * Execute an operation assembled by an authorized internal Helm adapter.
   * @param operation - Explicit argv, environment and execution limits.
   * @returns Bounded subprocess output for internal parsing.
   * @throws TimonelError if the executable has changed or execution fails.
   */
  async run(operation: HelmOperation): Promise<ProcessOutput> {
    await verifyBinary(this.#executable, this.#digest);
    return executeProcess({
      ...operation,
      executable: this.#executable,
      env: { ...operation.env, HELM_NO_PLUGINS: '1' },
    });
  }
}
