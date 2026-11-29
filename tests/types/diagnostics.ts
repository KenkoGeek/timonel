import { diagnostic, diagnosticReport, TimonelError, type DiagnosticReport } from 'timonel';

// Compile against the emitted package declarations, not the implementation.
const report: DiagnosticReport = diagnosticReport(['INCOMPLETE_EVIDENCE']);
if (report.outcome === 'incomplete') {
  const exitCode: 4 = report.exitCode;
  void exitCode;
}
const error = new TimonelError('INVALID_INPUT', { cause: new Error('internal') });
const code = error.diagnostic.code;
void code;

// @ts-expect-error Codes must belong to the registered catalog.
diagnostic('arbitrary text');
// @ts-expect-error Reports are immutable.
report.exitCode = 0;
// @ts-expect-error Outcome and exit code cannot disagree.
const inconsistent: DiagnosticReport = {
  schemaVersion: 1,
  outcome: 'blocked',
  exitCode: 0,
  diagnostics: [],
};
void inconsistent;
