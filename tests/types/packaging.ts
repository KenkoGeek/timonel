import { ChartDefinition, literal, valuesRef } from 'timonel';
const metadata = { name: 'fixture', version: '1.0.0' };
new ChartDefinition({
  kind: 'application',
  metadata,
  packaging: {
    notes: [literal('note'), valuesRef<{ message: string }>().field('message')],
    assets: [{ path: 'config.txt', content: 'data' }],
    ignoreAssets: ['config.txt'],
  },
});
new ChartDefinition({
  kind: 'application',
  metadata,
  packaging: {
    // @ts-expect-error Raw notes are not executable source.
    notes: ['{{ .Values.message }}'],
  },
});
new ChartDefinition({
  kind: 'application',
  metadata,
  packaging: {
    // @ts-expect-error NOTES requires a string expression.
    notes: [literal(42)],
  },
});
new ChartDefinition({
  kind: 'application',
  metadata,
  packaging: {
    // @ts-expect-error No arbitrary chart file injection.
    files: [{ path: 'templates/evil.yaml', content: 'raw' }],
  },
});
