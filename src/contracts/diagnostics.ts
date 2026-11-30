const outcomes = {
  success: { outcome: 'success', exitCode: 0 },
  failure: { outcome: 'failure', exitCode: 1 },
  'invalid-input': { outcome: 'invalid-input', exitCode: 2 },
  blocked: { outcome: 'blocked', exitCode: 3 },
  incomplete: { outcome: 'incomplete', exitCode: 4 },
} as const;

/** Machine-readable outcome of a Timonel operation. */
export type Outcome = keyof typeof outcomes;

type UnsuccessfulOutcome = Exclude<Outcome, 'success'>;
type OutcomeResult = Readonly<(typeof outcomes)[Outcome]>;

/** Severity of a diagnostic, independently of the operation outcome. */
export type DiagnosticSeverity = 'error' | 'warning';

interface Definition {
  readonly outcome: UnsuccessfulOutcome;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
}

// Fixed messages prevent arbitrary exception text from crossing the report boundary.
const definitions = {
  OPERATION_FAILED: {
    outcome: 'failure',
    severity: 'error',
    message: 'The operation failed.',
  },
  INVALID_INPUT: {
    outcome: 'invalid-input',
    severity: 'error',
    message: 'The input is invalid.',
  },
  BLOCKING_FINDING: {
    outcome: 'blocked',
    severity: 'error',
    message: 'A blocking finding prevents the requested operation.',
  },
  CHART_OFFLINE_ACQUISITION_BLOCKED: {
    outcome: 'blocked',
    severity: 'error',
    message:
      'Offline compilation requires verified cached chart locks; fresh acquisition is disabled.',
  },
  ARTIFACT_FINGERPRINT_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The build capability fingerprint does not match the expected profile.',
  },
  ARTIFACT_REGISTRY_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The registered artifact is missing, unsafe, or does not match the rebuilt evidence.',
  },
  CHART_ARCHIVE_UNSAFE: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The chart archive contains invalid or unsafe entries.',
  },
  CHART_ARCHIVE_LIMIT: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The chart archive exceeds an admission limit.',
  },
  CHART_ACQUISITION_FAILED: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The chart could not be acquired and validated.',
  },
  CHART_NETWORK_NOT_AUTHORIZED: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Remote chart acquisition requires explicit network authorization.',
  },
  CHART_SOURCE_NOT_FOUND: {
    outcome: 'blocked',
    severity: 'error',
    message: 'No chart matches the requested source and version.',
  },
  CHART_SOURCE_DIGEST_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Acquired chart content does not match its pinned digest.',
  },
  CHART_SOURCE_AMBIGUOUS: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Multiple distinct chart candidates match the selected version or digest.',
  },
  VALUE_SCHEMA_VIOLATION: {
    outcome: 'invalid-input',
    severity: 'error',
    message: 'The supplied values violate a schema constraint.',
  },
  VALUE_SCHEMA_UNKNOWN: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The supplied values reach a schema region without validated coverage.',
  },
  VALUE_VALIDATION_INPUT: {
    outcome: 'invalid-input',
    severity: 'error',
    message: 'The supplied values are not supported JSON data.',
  },
  VALUE_VALIDATION_LIMIT: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Values validation exceeded an execution or admission limit.',
  },
  SUPPLEMENTAL_CONTRACT_INVALID: {
    outcome: 'invalid-input',
    severity: 'error',
    message: 'The supplemental values contract is invalid or targets no unknown region.',
  },
  SUPPLEMENTAL_CONTRACT_UNSAFE: {
    outcome: 'blocked',
    severity: 'error',
    message:
      'The supplemental values contract could replace an existing or unresolved upstream constraint.',
  },
  VALUE_SCHEMA_INVALID: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The values schema document is invalid.',
  },
  VALUE_SCHEMA_LIMIT: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The values schema exceeds an admission limit.',
  },
  CHART_CACHE_MISS: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The requested verified content is not available in the offline cache.',
  },
  CHART_CACHE_CORRUPT: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Cached content does not match its expected digest or lock.',
  },
  CHART_CACHE_UNSAFE: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The cache contains an unsafe filesystem entry.',
  },
  CHART_LOCK_INVALID: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The chart lock schema or canonical digest is invalid.',
  },
  CHART_LOCK_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The chart dependency closure does not match the locked content.',
  },
  CHART_DEPENDENCY_MISSING: {
    outcome: 'blocked',
    severity: 'error',
    message: 'A declared chart dependency is absent from the admitted archive.',
  },
  CHART_DEPENDENCY_AMBIGUOUS: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Chart dependencies have ambiguous names, aliases or matching versions.',
  },
  CHART_DEPENDENCY_CYCLE: {
    outcome: 'blocked',
    severity: 'error',
    message: 'A chart dependency repeats an ancestor identity.',
  },
  CHART_DEPENDENCY_UNSUPPORTED: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The dependency metadata is outside the supported lock profile.',
  },
  CHART_MIXED_FILES_REQUIRED: {
    outcome: 'invalid-input',
    severity: 'error',
    message: 'Mixed chart dependencies require the binary-aware chart file compiler.',
  },
  CHART_SCHEMA_VALIDATION_REQUIRED: {
    outcome: 'invalid-input',
    severity: 'error',
    message: 'Schema-bound native charts require the asynchronous chart file compiler.',
  },
  CHART_NATIVE_VALUES_BLOCKED: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Native chart values lack supported and validated configuration evidence.',
  },
  CHART_IMPORTED_VALUES_BLOCKED: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Imported dependency values lack supported and validated configuration evidence.',
  },
  CHART_FILE_COLLISION: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Generated chart files contain a duplicate path or a file-directory collision.',
  },
  GRAPH_DUPLICATE_COMPONENT: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Register each graph component and resource chart only once.',
  },
  GRAPH_ENDPOINT_UNKNOWN: {
    outcome: 'blocked',
    severity: 'error',
    message: 'A binding refers to a missing graph component or undeclared port.',
  },
  GRAPH_ENDPOINT_CONTRACT_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'A binding does not match its declared component port contract.',
  },
  GRAPH_CYCLE: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Remove cyclic component dependencies before compilation.',
  },
  PORT_DUPLICATE: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Declare each port name only once per direction within a component.',
  },
  PORT_ENDPOINT_UNKNOWN: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Connect only ports declared on components registered in this voyage.',
  },
  PORT_DIRECTION_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Connect an output to an input.',
  },
  PORT_TYPE_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Connect ports with matching semantic type identifiers.',
  },
  PORT_SENSITIVITY_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'A secret output requires a secret input.',
  },
  PORT_PRESENCE_MISMATCH: {
    outcome: 'blocked',
    severity: 'error',
    message: 'An optional output cannot satisfy a required input.',
  },
  PORT_INPUT_ALREADY_BOUND: {
    outcome: 'blocked',
    severity: 'error',
    message: 'An input accepts only one producing output.',
  },
  PORT_REQUIRED_INPUT_MISSING: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Connect every required input before compilation.',
  },
  HELM_ENGINE_UNSUPPORTED: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Use a certified stable Helm 4 executable for this platform.',
  },
  HELM_ENGINE_CAPABILITY_MISSING: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The Helm executable lacks a required CLI capability.',
  },
  HELM_ENGINE_INTEGRITY_FAILED: {
    outcome: 'blocked',
    severity: 'error',
    message: 'The Helm executable does not match the certified binary digest.',
  },
  HELM_PROCESS_START_FAILED: {
    outcome: 'failure',
    severity: 'error',
    message: 'The Helm subprocess could not be started.',
  },
  HELM_PROCESS_FAILED: {
    outcome: 'failure',
    severity: 'error',
    message: 'The Helm subprocess exited unsuccessfully.',
  },
  HELM_PROCESS_TIMEOUT: {
    outcome: 'failure',
    severity: 'error',
    message: 'The Helm subprocess exceeded its execution deadline.',
  },
  HELM_PROCESS_CANCELLED: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'The Helm subprocess was cancelled.',
  },
  HELM_PROCESS_OUTPUT_LIMIT: {
    outcome: 'failure',
    severity: 'error',
    message: 'The Helm subprocess exceeded its output limit.',
  },
  HELM_PROCESS_TERMINATION_FAILED: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'Termination of the Helm subprocess could not be confirmed.',
  },
  INSPECT_SCHEMA_EXTERNAL_REFERENCE: {
    outcome: 'incomplete',
    severity: 'warning',
    message:
      'Offline inspection cannot admit external schema resolution or unsupported schema scopes.',
  },
  INSPECT_LINT_FAILED: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Strict Helm lint did not pass.',
  },
  INSPECT_RENDER_FAILED: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'A required client-side render sample could not be evaluated.',
  },
  INSPECT_RENDER_NONDETERMINISTIC: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'Repeated client-side render samples differed in the same release mode.',
  },
  POLICY_RENDER_INVALID: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Rendered evidence contains malformed YAML or duplicate mapping keys.',
  },
  POLICY_RENDER_UNSUPPORTED: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'Rendered evidence uses unsupported YAML or collection semantics.',
  },
  POLICY_RENDER_LIMIT: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'Rendered evidence exceeds the policy evaluation budget.',
  },
  POLICY_RESOURCE_INVALID: {
    outcome: 'blocked',
    severity: 'error',
    message: 'A rendered document lacks a supported Kubernetes resource envelope.',
  },
  POLICY_IDENTITY_DUPLICATE: {
    outcome: 'blocked',
    severity: 'error',
    message: 'Rendered resources have a duplicate declared identity.',
  },
  POLICY_IDENTITY_UNKNOWN: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'A generated name or unresolved namespace scope prevents identity comparison.',
  },
  POLICY_SECRET_PAYLOAD: {
    outcome: 'blocked',
    severity: 'error',
    message: 'A rendered core Secret includes inline data prohibited by the selected policy.',
  },
  POLICY_RULE_NOT_EVALUATED: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'A policy rule could not be evaluated against the available evidence.',
  },
  INCOMPLETE_EVIDENCE: {
    outcome: 'incomplete',
    severity: 'warning',
    message: 'The available evidence is incomplete.',
  },
} as const satisfies Record<string, Definition>;

/** Stable identifier for a registered diagnostic. */
export type DiagnosticCode = keyof typeof definitions;

/** Safe, immutable diagnostic suitable for human and machine-readable output. */
export interface Diagnostic {
  /** Stable identifier; consumers should not parse the human-readable message. */
  readonly code: DiagnosticCode;
  /** Whether this diagnostic represents an error or warning. */
  readonly severity: DiagnosticSeverity;
  /** Outcome associated with the diagnostic. */
  readonly outcome: UnsuccessfulOutcome;
  /** Catalog message; never populated from an underlying exception. */
  readonly message: string;
}

/**
 * Versioned report. The outcome discriminates its corresponding literal exit code.
 *
 * @remarks
 * An incomplete report is not approval to mutate a release. New reports may
 * compose this envelope with separately validated domain-specific evidence.
 */
export type DiagnosticReport = Readonly<{
  /** JSON contract version, independent of the package version. */
  schemaVersion: 1;
  /** Diagnostics in the order supplied by the operation. */
  diagnostics: readonly Diagnostic[];
}> &
  OutcomeResult;

/**
 * Resolve a diagnostic from the fixed catalog.
 *
 * @param code - Registered diagnostic identifier.
 * @returns An immutable diagnostic containing only public fields.
 * @throws TypeError if a JavaScript caller supplies an unregistered code.
 */
export function diagnostic(code: DiagnosticCode): Diagnostic {
  if (typeof code !== 'string' || !Object.hasOwn(definitions, code)) {
    throw new TypeError('Unknown diagnostic code.');
  }
  return Object.freeze({ code, ...definitions[code] });
}

/**
 * Create an operation report from registered diagnostic codes.
 *
 * @param codes - Diagnostics to include; an empty list represents success.
 * @returns Immutable versioned report and matching CLI exit code.
 * @remarks
 * When several outcomes occur, failure takes precedence over invalid input,
 * blocked, incomplete, and success, in that order. Input order cannot change
 * the final status. No arbitrary exception text is serialized.
 */
export function diagnosticReport(codes: readonly DiagnosticCode[] = []): DiagnosticReport {
  if (!Array.isArray(codes)) {
    throw new TypeError('Diagnostic codes must be an array.');
  }
  const diagnostics: Diagnostic[] = [];
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index];
    if (!Object.hasOwn(codes, index) || code === undefined) {
      throw new TypeError('Diagnostic codes must not contain missing entries.');
    }
    diagnostics.push(diagnostic(code));
  }
  Object.freeze(diagnostics);
  const priority: readonly UnsuccessfulOutcome[] = [
    'failure',
    'invalid-input',
    'blocked',
    'incomplete',
  ];
  const outcome =
    priority.find((candidate) => diagnostics.some((entry) => entry.outcome === candidate)) ??
    'success';

  return Object.freeze({
    schemaVersion: 1,
    ...outcomes[outcome],
    diagnostics,
  });
}

/**
 * Library error that preserves its cause for callers but serializes only a safe diagnostic.
 *
 * @remarks
 * The cause and stack can contain sensitive information. Never log or serialize
 * them at a public reporting boundary.
 */
export class TimonelError extends Error {
  readonly #diagnostic: Diagnostic;

  /**
   * @param code - Registered diagnostic identifier.
   * @param options - Native error options; an underlying cause stays out of JSON.
   */
  constructor(code: DiagnosticCode, options?: ErrorOptions) {
    const entry = diagnostic(code);
    super(entry.message, options);
    this.name = 'TimonelError';
    this.#diagnostic = entry;
  }

  /** Safe diagnostic associated with this error. */
  get diagnostic(): Diagnostic {
    return this.#diagnostic;
  }

  /** Return only catalog fields when serialized to JSON. */
  toJSON(): Diagnostic {
    return this.#diagnostic;
  }
}
