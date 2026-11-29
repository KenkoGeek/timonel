import { Worker } from 'node:worker_threads';
import { diagnosticReport, TimonelError } from '../contracts/diagnostics.js';
import { ValueSchema } from './schema.js';
import { snapshotValidationInput } from './validation-input.js';
import type { SchemaData } from './schema-model.js';
import type {
  ValuesValidationIssue,
  ValuesValidationReport,
  ValidationRequest,
} from './validation-model.js';

const DEADLINE_MS = 5_000;

function issue(code: 'VALUE_VALIDATION_INPUT' | 'VALUE_VALIDATION_LIMIT'): ValuesValidationIssue {
  return {
    code,
    keyword: code === 'VALUE_VALIDATION_INPUT' ? 'input' : 'budget',
    instancePointer: '',
    schemaPointer: '',
  };
}
function report(
  schema: ValueSchema,
  items: readonly ValuesValidationIssue[],
): ValuesValidationReport {
  const issues = Object.freeze(items.map((item) => Object.freeze({ ...item })));
  const envelope = diagnosticReport(issues.map((item) => item.code));
  return Object.freeze({
    ...envelope,
    valid: envelope.outcome === 'success',
    provenance: schema.provenance,
    issues,
  });
}

async function evaluate(request: ValidationRequest): Promise<readonly ValuesValidationIssue[]> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./validation-worker.js', import.meta.url), {
        workerData: request,
        execArgv: [],
        resourceLimits: {
          maxOldGenerationSizeMb: 128,
          maxYoungGenerationSizeMb: 32,
          stackSizeMb: 4,
        },
      });
    } catch {
      resolve([issue('VALUE_VALIDATION_LIMIT')]);
      return;
    }
    let settled = false;
    const finish = (items: readonly ValuesValidationIssue[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Wait for termination before returning evidence. Never leave a regex
      // worker running after a failed or timed-out validation.
      void worker.terminate().then(
        () => resolve(items),
        () => resolve([issue('VALUE_VALIDATION_LIMIT')]),
      );
    };
    const timer = setTimeout(() => finish([issue('VALUE_VALIDATION_LIMIT')]), DEADLINE_MS);
    worker.once('message', (items: ValuesValidationIssue[]) => finish(items));
    worker.once('error', () => finish([issue('VALUE_VALIDATION_LIMIT')]));
    worker.once('exit', () => finish([issue('VALUE_VALIDATION_LIMIT')]));
  });
}

/**
 * Evaluate the supported imported schema profile against bounded JSON values.
 * @param schema - Branded immutable ValueSchema.
 * @param values - Untrusted JSON-compatible input; no coercion or mutation.
 * @returns Immutable diagnostic report with schema and instance pointers.
 * @remarks Unknown configured regions block validation. The evaluation worker
 * has a bounded deadline and memory budget, including regex evaluation.
 * No remote references, defaults, Helm merge or template evaluation.
 */
export async function validateValues(
  schema: ValueSchema,
  values: unknown,
): Promise<ValuesValidationReport> {
  if (!ValueSchema.is(schema)) throw new TimonelError('INVALID_INPUT');
  let data: SchemaData;
  try {
    data = snapshotValidationInput(values);
  } catch (error) {
    return report(schema, [
      issue(
        error instanceof TimonelError && error.diagnostic.code === 'VALUE_VALIDATION_LIMIT'
          ? 'VALUE_VALIDATION_LIMIT'
          : 'VALUE_VALIDATION_INPUT',
      ),
    ]);
  }
  return report(schema, await evaluate({ root: schema.root, values: data }));
}
