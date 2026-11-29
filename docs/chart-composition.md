# Native chart composition

The internal composition stage assembles native chart metadata, defaults and
already-lowered template files into an immutable, path-sorted file list.
Each distinct native definition is lowered once per composition. Its templates
are copied into each physical chart location. Repeated dependency aliases
within a parent share a single vendored child directory, leaving Helm to apply
its normal alias and value-coalescing behavior.

The lowering stage may produce files only under the chart's templates directory.
Paths must use portable lowercase ASCII segments, and library template basenames
must start with an underscore. Duplicate paths, file-directory collisions,
traversal, metadata replacement, sparse arrays, proxies and accessors are
rejected. File contents are preserved as strings and are not evaluated by
the composition stage.

This is an internal boundary for trusted compiler emitters, not a public
raw-template API. The native-only entry point does not discover or resolve imported charts, verify
archives, synthesize cdk8s resources, validate global helper collisions,
resolve port payloads or publish files. Those capabilities require their
respective compiler and importer stages. The current integration fixture
uses independent test-only observation templates to verify placement and
Helm dependency semantics; it does not certify native resource synthesis.

See [Helm charts](https://helm.sh/docs/topics/charts/) and
[the Helm 4.3.2 template engine](https://github.com/helm/helm/blob/v4.3.2/pkg/engine/engine.go).

## Mixed native and imported dependencies

Use the existing import API to acquire a chart, or replay a cached lock. A
native chart can then declare either a native dependency or a verified
`ImportedDependency`. The original archive is never unpacked and repackaged
by the composition stage.

```ts
import { ChartDefinition, compileChartFiles, importChart, type ContentDigest } from 'timonel';

async function compose(cacheRoot: string, lockDigest: ContentDigest) {
  const worker = await importChart({ kind: 'cached', lockDigest }, { cacheRoot });
  const chart = new ChartDefinition({
    kind: 'umbrella',
    metadata: { name: 'fleet', version: '1.0.0' },
    dependencies: [{ chart: worker, alias: 'primary' }],
  });
  return compileChartFiles(chart);
}
```

Supply the actual cached lock digest.
`compileChartFiles` returns a sorted list of native text files and binary
archive entries. For a binary entry, use `read()` to obtain a defensive
copy of the exact original bytes. The entry includes its SHA-256 digest,
canonical ChartLock, schema provenance and, for OCI charts, the original
manifest via `readManifest()`. Alias occurrences share one archive per
parent. Distinct children with the same original name or effective alias
are rejected.

Composition rechecks the complete lock offline. It does not resolve sources,
write files, execute Helm, or contact registries. Native template lowering
remains an internal compiler stage. `compileChartDefinitions` is native-only
and rejects mixed trees rather than returning an incomplete chart.

Explicit imported values must satisfy the admitted schema or supplemental
contract. Unconfigured opaque imports may have incomplete schema coverage.
At this stage, global values, import-values, ancestor overrides affecting
imported charts, and explicit configuration of imported charts with nested
dependencies are rejected rather than approximating Helm coalescing.
The effective overlay stage must resolve those cases. The existing
`ChartValues` mapping does not statically enforce the imported schema;
use generated values types plus runtime validation.

The original compressed archive is preserved in the compiled chart file
tree. Helm may reserialize dependencies when it packages a parent chart;
byte-identical preservation inside a Helm-repacked parent is not promised.
Full package-level provenance, cdk8s synthesis, and cluster lifecycle
certification are separate gates.

See [chart sources](chart-sources.md), [chart locks](chart-lock.md) and
[Helm chart dependencies](https://helm.sh/docs/topics/charts/).
