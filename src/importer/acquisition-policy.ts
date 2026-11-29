import { AsyncLocalStorage } from 'node:async_hooks';
import { TimonelError } from '../contracts/diagnostics.js';

const offline = new AsyncLocalStorage<true>();

/** @internal Restrict the standard importer to verified cache replay within this async operation. */
export function withOfflineImports<T>(operation: () => Promise<T>): Promise<T> {
  return offline.run(true, operation);
}

/** @internal Reject fresh acquisition before Helm or an origin can be contacted. */
export function assertAcquisitionAllowed(): void {
  if (offline.getStore() === true) throw new TimonelError('CHART_OFFLINE_ACQUISITION_BLOCKED');
}
