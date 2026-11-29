import type { Values as Supported } from '../fixtures/importer/values-types/supported.js';
import type { Values as Partial } from '../fixtures/importer/values-types/partial.js';
import type { Values as Missing } from '../fixtures/importer/values-types/missing.js';
import type { Values as Contracted } from '../fixtures/importer/values-types/contracted.js';

// These declaration fixtures are compared byte-for-byte with actual
// generator output in schema.test.ts before consumer certification.
const supported: Supported = {
  enabled: false,
  replicas: 0,
  mode: 'safe',
  endpoints: [{ name: 'api', port: 8080 }],
  labels: { team: 'infra' },
  target: null,
};
const partial: Partial = { enabled: true };
const contracted: Contracted = { enabled: true, future: false };
// @ts-expect-error unknown enum member
const wrongMode: Supported = { ...supported, mode: 'other' };
// @ts-expect-error nested item type
const wrongEndpoint: Supported = { ...supported, endpoints: [{ name: 'api', port: '8080' }] };
// @ts-expect-error typed map
const wrongMap: Supported = { ...supported, labels: { team: 1 } };
// @ts-expect-error optional does not admit undefined
const wrongNote: Supported = { ...supported, note: undefined };
// @ts-expect-error required fields cannot be omitted
const missingRequired: Supported = { enabled: true };
// @ts-expect-error unresolved external references cannot be configured
const external: Partial = { ...partial, external: 'value' };
// @ts-expect-error unsupported constraints cannot be configured
const unsupported: Partial = { ...partial, unsupported: 'value' };
// @ts-expect-error unconstrained region requires a contract
const uncontracted: Partial = { ...partial, future: true };
// @ts-expect-error absence of a schema does not imply a configurable object
const missing: Missing = {};
// @ts-expect-error supplemental schema does not admit strings
const wrongContract: Contracted = { ...contracted, future: 'true' };
// @ts-expect-error supplemental coverage cannot unlock unrelated external references
const stillExternal: Contracted = { ...contracted, external: 'value' };
// @ts-expect-error generated collections are readonly
supported.endpoints.push({ name: 'other', port: 80 });
void [
  wrongMode,
  wrongEndpoint,
  wrongMap,
  wrongNote,
  missingRequired,
  external,
  unsupported,
  uncontracted,
  missing,
  wrongContract,
  stillExternal,
];
