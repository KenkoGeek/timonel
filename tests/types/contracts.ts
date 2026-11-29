import {
  SupplementalContract,
  applySupplementalContracts,
  ValueSchema,
  type ImportedChart,
} from 'timonel';
declare const chart: ImportedChart;
const supplement = SupplementalContract.read('', new TextEncoder().encode('{"type":"string"}'));
const view = chart.withContracts([supplement]);
const schema: ValueSchema = applySupplementalContracts(ValueSchema.read(), [supplement]);
void [view, schema];
// @ts-expect-error unadmitted contract
chart.withContracts([{ pointer: '', schema }]);
// @ts-expect-error schema must be admitted bytes
SupplementalContract.read('', { type: 'string' });
// @ts-expect-error immutable target
supplement.pointer = '/other';
