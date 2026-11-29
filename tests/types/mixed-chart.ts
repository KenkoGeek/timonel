import {
  ChartDefinition,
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
  const files: readonly ChartFile[] = await compileChartFiles(root);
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
void mixed;
