import {
  ChartDefinition,
  ValueSchema,
  compileChartFiles,
  importChart,
  type ChartDependency,
  type ImportedDependency,
  type ChartFile,
  type ImportedChartFile,
} from 'timonel';

async function mixed(cacheRoot: string) {
  const imported = await importChart(
    { kind: 'cached', lockDigest: 'sha256:example' },
    { cacheRoot },
  );
  const native = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'api', version: '1.0.0' },
  });
  const dependency = {
    chart: imported,
    alias: 'worker',
    conditions: ['worker.enabled'],
  } satisfies ImportedDependency;
  const dependencies: readonly ChartDependency[] = [{ chart: native }, dependency];
  const root = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies,
  });
  const files: readonly ChartFile[] = await compileChartFiles(root, { worker: { enabled: true } });
  // @ts-expect-error A values overlay is data, not a function.
  await compileChartFiles(root, { worker: () => true });
  // @ts-expect-error A values overlay must be a mapping.
  await compileChartFiles(root, ['enabled']);
  for (const file of files) {
    if ('read' in file) {
      const archive: ImportedChartFile = file;
      const bytes: Uint8Array = archive.read();
      await archive.lock.verify(bytes, archive.readManifest());
      // @ts-expect-error Binary entries are not mutable text.
      archive.content = 'raw';
    } else {
      const text: string = file.content;
      void text;
    }
  }
  // @ts-expect-error An unresolved URL is not a verified dependency.
  const bad: ImportedDependency = { chart: 'oci://registry.example.invalid/worker' };
  // @ts-expect-error Native charts cannot masquerade as imported charts.
  const wrong: ImportedDependency = { chart: native };
  // @ts-expect-error Raw archives are not accepted as child charts.
  const raw: ChartDependency = { chart: new Uint8Array() };
  void bad;
  void wrong;
  void raw;
}
async function nativeSchema() {
  const schema = ValueSchema.read(
    Buffer.from('{"type":"object","properties":{"count":{"type":"integer"}}}'),
  );
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'example', version: '1.0.0' },
    values: { count: 1 },
    valuesSchema: schema,
  });
  const valid: boolean = (await root.validate({ count: 0 })).valid;
  await compileChartFiles(root, { count: 0 });
  new ChartDefinition({
    kind: 'application',
    metadata: { name: 'example', version: '1.0.0' },
    // @ts-expect-error Schema must be an admitted ValueSchema rather than a raw object.
    valuesSchema: { type: 'object' },
  });
  // @ts-expect-error Values must be a mapping.
  await root.validate('invalid');
  return valid;
}
void nativeSchema;
void mixed;
