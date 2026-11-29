import { parentPort, workerData } from 'node:worker_threads';
import { evaluateValues } from './validation-core.js';
import type { ValidationRequest } from './validation-model.js';

// Only the library's internal admission boundary constructs this request.
const request: ValidationRequest = workerData;
if (parentPort === null) throw new Error('Missing validation worker port.');
try {
  parentPort.postMessage(evaluateValues(request.root, request.values));
} catch {
  // Fail closed without serializing schema contents, values or exception causes.
  parentPort.postMessage([
    { code: 'VALUE_VALIDATION_LIMIT', keyword: 'budget', instancePointer: '', schemaPointer: '' },
  ]);
}
