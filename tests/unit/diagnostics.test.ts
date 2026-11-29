import assert from 'node:assert/strict';
import test from 'node:test';
import {
  diagnostic,
  diagnosticReport,
  TimonelError,
  type DiagnosticCode,
  type Outcome,
} from 'timonel';

const cases: readonly [readonly DiagnosticCode[], Outcome, number][] = [
  [[], 'success', 0],
  [['OPERATION_FAILED'], 'failure', 1],
  [['INVALID_INPUT'], 'invalid-input', 2],
  [['BLOCKING_FINDING'], 'blocked', 3],
  [['INCOMPLETE_EVIDENCE'], 'incomplete', 4],
];

for (const [codes, outcome, exitCode] of cases) {
  test(`report maps ${outcome} to exit code ${exitCode}`, () => {
    const report = diagnosticReport(codes);
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.outcome, outcome);
    assert.equal(report.exitCode, exitCode);
    assert.deepEqual(
      report.diagnostics.map((entry) => entry.code),
      codes,
    );
    assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  });
}

test('mixed diagnostic outcomes have deterministic precedence', () => {
  const codes: DiagnosticCode[] = [
    'INCOMPLETE_EVIDENCE',
    'BLOCKING_FINDING',
    'INVALID_INPUT',
    'OPERATION_FAILED',
  ];
  assert.equal(diagnosticReport(codes).exitCode, 1);
  assert.equal(diagnosticReport([...codes].reverse()).exitCode, 1);
  assert.equal(diagnosticReport(codes.slice(0, 3)).exitCode, 2);
  assert.equal(diagnosticReport(codes.slice(0, 2)).exitCode, 3);
});

test('report snapshots and freezes its diagnostic data', () => {
  const codes: DiagnosticCode[] = ['INVALID_INPUT'];
  const report = diagnosticReport(codes);
  codes.push('OPERATION_FAILED');
  assert.equal(report.diagnostics.length, 1);
  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(report.diagnostics));
  assert.ok(Object.isFrozen(report.diagnostics[0]));
  assert.equal(Reflect.set(report, 'exitCode', 0), false);
});

test('unknown codes and inherited catalog keys are rejected without echoing them', () => {
  for (const value of ['unknown-secret', 'constructor', '__proto__']) {
    assert.throws(() => Reflect.apply(diagnostic, undefined, [value]), {
      name: 'TypeError',
      message: 'Unknown diagnostic code.',
    });
  }
});

test('native Error cause is preserved without exposing private exception details in JSON', () => {
  const cause = new Error('private-token=sample-secret');
  const error = new TimonelError('OPERATION_FAILED', { cause });
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'TimonelError');
  assert.equal(error.cause, cause);
  assert.equal(error.message, diagnostic('OPERATION_FAILED').message);
  const serialized = JSON.stringify(error);
  assert.deepEqual(JSON.parse(serialized), diagnostic('OPERATION_FAILED'));
  assert.doesNotMatch(serialized, /sample-secret|stack|cause/);
});

test('rejects coercible objects without serializing their contents', () => {
  const forged = { toString: () => 'INVALID_INPUT', private: 'sample-secret' };
  assert.throws(() => Reflect.apply(diagnostic, undefined, [forged]), {
    name: 'TypeError',
    message: 'Unknown diagnostic code.',
  });
});

test('rejects sparse arrays and non-array inputs rather than reporting success', () => {
  const sparse: DiagnosticCode[] = [];
  sparse.length = 1;
  assert.throws(() => diagnosticReport(sparse), {
    name: 'TypeError',
    message: 'Diagnostic codes must not contain missing entries.',
  });
  assert.throws(() => Reflect.apply(diagnosticReport, undefined, [null]), {
    name: 'TypeError',
    message: 'Diagnostic codes must be an array.',
  });
});
