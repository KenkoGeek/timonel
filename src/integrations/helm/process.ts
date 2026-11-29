import { execFile, type ExecFileException } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { TimonelError, type DiagnosticCode } from '../../contracts/diagnostics.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_TIMER_MS = 2_147_483_647;
const TERMINATION_GRACE_MS = 5_000;

type StopCode = 'HELM_PROCESS_TIMEOUT' | 'HELM_PROCESS_CANCELLED';

/** Internal subprocess request assembled only by trusted Helm adapters. */
export interface ProcessRequest {
  /** Absolute path to a trusted executable, verified by the engine boundary. */
  readonly executable: string;
  /** Native argument vector; never a shell command or a credential transport. */
  readonly args: readonly string[];
  /** Explicit child environment; the parent environment is not inherited. */
  readonly env?: Readonly<Record<string, string>>;
  /** Absolute working directory, if required by the operation. */
  readonly cwd?: string;
  /** Positive execution deadline in milliseconds (default: 30,000). */
  readonly timeoutMs?: number;
  /** Positive byte budget for each output stream (default: 16 MiB). */
  readonly maxBufferBytes?: number;
  /** Optional cancellation signal; its reason is never exposed. */
  readonly signal?: AbortSignal;
}

/**
 * Successful process output, deliberately excluded from ordinary JSON and inspection.
 *
 * @remarks
 * Both getters return sensitive raw data for internal parsers only. Do not log
 * them or attach them to diagnostics. Nothing on this class is a public authoring API.
 */
export class ProcessOutput {
  readonly #stdout: string;
  readonly #stderr: string;

  /** Store the exact decoded UTF-8 output from a successful process. */
  constructor(stdout: string, stderr: string) {
    this.#stdout = stdout;
    this.#stderr = stderr;
    Object.freeze(this);
  }

  /** Raw stdout for internal processing. */
  get stdout(): string {
    return this.#stdout;
  }

  /** Raw stderr for internal processing. */
  get stderr(): string {
    return this.#stderr;
  }

  /** Safe metadata only; child output is never serialized implicitly. */
  toJSON(): Readonly<{ exitCode: 0 }> {
    return Object.freeze({ exitCode: 0 });
  }
}

interface ValidatedRequest {
  executable: string;
  args: string[];
  env: Record<string, string>;
  cwd: string | undefined;
  timeoutMs: number;
  maxBufferBytes: number;
  signal: AbortSignal | undefined;
}

function validString(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\0');
}

function validBudget(value: number, maximum = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= maximum;
}

function invalidRequest(): never {
  throw new TimonelError('INVALID_INPUT');
}

function validate(request: ProcessRequest): ValidatedRequest {
  if (
    !validString(request.executable) ||
    !isAbsolute(request.executable) ||
    !Array.isArray(request.args) ||
    (request.signal !== undefined && !(request.signal instanceof AbortSignal)) ||
    (request.cwd !== undefined && (!validString(request.cwd) || !isAbsolute(request.cwd)))
  ) {
    invalidRequest();
  }
  // Iterate the array rather than using map/every, which skip sparse entries.
  const args: string[] = [];
  for (const arg of request.args) {
    if (!validString(arg)) invalidRequest();
    args.push(arg);
  }

  const entries = Object.entries(request.env ?? {});
  for (const [key, value] of entries) {
    if (!validString(key) || key.length === 0 || key.includes('=') || !validString(value)) {
      invalidRequest();
    }
  }
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBufferBytes = request.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;
  if (!validBudget(timeoutMs, MAX_TIMER_MS) || !validBudget(maxBufferBytes)) {
    invalidRequest();
  }

  return {
    executable: request.executable,
    args,
    env: Object.fromEntries(entries),
    cwd: request.cwd,
    timeoutMs,
    maxBufferBytes,
    signal: request.signal,
  };
}

// Native execFile errors can embed the executable, arguments and stderr.
// Keep the native classification only; never retain or serialize the raw error.
function failureCode(error: ExecFileException): DiagnosticCode {
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return 'HELM_PROCESS_OUTPUT_LIMIT';
  }
  if (typeof error.code === 'string' && !error.signal) {
    return 'HELM_PROCESS_START_FAILED';
  }
  return 'HELM_PROCESS_FAILED';
}

/**
 * Run a trusted executable directly with bounded output and execution time.
 *
 * @param request - Validated internal operation input, never raw user commands.
 * @returns Sensitive output for internal parsing, only on successful exit.
 * @throws TimonelError for invalid input, cancellation, timeout or execution failure.
 * @remarks
 * No implicit parent environment, shell expansion, or raw error cause.
 * Cancellation and timeout attempt to forcibly stop the direct process and close
 * its pipes. A failed signal or missing termination confirmation is reported as
 * incomplete evidence, not as a successful stop.
 * This is not a sandbox or process-tree supervisor. Plugin/post-renderer and
 * network authorization belong to the Helm engine and operation boundaries.
 * Do not call Helm through this primitive before the T100 engine gate.
 */
export async function executeProcess(request: ProcessRequest): Promise<ProcessOutput> {
  const input = validate(request);
  if (input.signal?.aborted) throw new TimonelError('HELM_PROCESS_CANCELLED');

  return new Promise<ProcessOutput>((resolve, reject) => {
    let output: ProcessOutput | undefined;
    let failure: DiagnosticCode | undefined;
    let stopped: StopCode | undefined;

    try {
      const child = execFile(
        input.executable,
        input.args,
        {
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
          env: input.env,
          shell: false,
          encoding: 'utf8',
          maxBuffer: input.maxBufferBytes,
          killSignal: 'SIGKILL',
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (error) {
            failure = failureCode(error);
          } else {
            output = new ProcessOutput(stdout, stderr);
          }
        },
      );

      // Node's execFile AbortSignal path delegates to spawn, which can use SIGTERM.
      // Own the deadline/cancellation so a process ignoring SIGTERM cannot hang.
      let confirmationTimer: ReturnType<typeof setTimeout> | undefined;
      const exited = (): boolean => child.exitCode !== null || child.signalCode !== null;
      const terminationFailed = (): void => {
        cleanup();
        // Do not keep the host event loop alive indefinitely if the OS refuses
        // to terminate a child. Its outcome is unknown and must not be retried blindly.
        child.unref();
        reject(new TimonelError('HELM_PROCESS_TERMINATION_FAILED'));
      };
      const stop = (code: StopCode): void => {
        if (stopped !== undefined) return;
        stopped = code;
        try {
          // kill() returns false both when the process already exited and when
          // the OS refuses the signal. Only observed exit proves termination.
          if (!exited() && !child.killed && !child.kill('SIGKILL') && !exited()) {
            terminationFailed();
            return;
          }
          confirmationTimer = setTimeout(terminationFailed, TERMINATION_GRACE_MS);
        } catch {
          terminationFailed();
        } finally {
          // Descendants may retain inherited pipes after the direct child exits.
          child.stdout?.destroy();
          child.stderr?.destroy();
          child.stdin?.destroy();
        }
      };
      const abort = (): void => stop('HELM_PROCESS_CANCELLED');
      const timer = setTimeout(() => stop('HELM_PROCESS_TIMEOUT'), input.timeoutMs);
      const cleanup = (): void => {
        clearTimeout(timer);
        if (confirmationTimer !== undefined) clearTimeout(confirmationTimer);
        input.signal?.removeEventListener('abort', abort);
      };

      child.once('close', () => {
        cleanup();
        const code = stopped ?? failure;
        if (code !== undefined) reject(new TimonelError(code));
        else if (output !== undefined) resolve(output);
        else reject(new TimonelError('HELM_PROCESS_FAILED'));
      });
      // Close stdin: this boundary does not accept credentials or input via argv.
      child.stdin?.end();
      input.signal?.addEventListener('abort', abort, { once: true });
      if (input.signal?.aborted) abort();
    } catch {
      reject(new TimonelError('HELM_PROCESS_START_FAILED'));
    }
  });
}
