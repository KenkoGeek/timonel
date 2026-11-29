import {
  ValueSchema,
  importChart,
  generateTypes,
  type ImportedChart,
  type ContentDigest,
} from 'timonel';
declare const digest: ContentDigest;
const chart: ImportedChart = await importChart(
  { kind: 'cached', lockDigest: digest },
  { cacheRoot: '/cache' },
);
const declaration: string = generateTypes(chart).declaration;
void declaration;
await chart.validate({ enabled: true });
// @ts-expect-error Source discriminants require their own fields.
await importChart({ kind: 'cached' }, { cacheRoot: '/cache' });
// @ts-expect-error Generated types require a branded import result.
generateTypes({ schema: chart.schema });
// @ts-expect-error Cache configuration is mandatory.
await importChart({ kind: 'local', path: 'chart.tgz' }, {});
// @ts-expect-error Imported schema cannot be replaced.
chart.schema = ValueSchema.read();
