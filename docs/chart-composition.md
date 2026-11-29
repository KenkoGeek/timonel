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

## Environment overlays and authored values contracts

Pass an optional values mapping as the second argument to
`compileChartFiles(root, overlay)`. The overlay is a compile-time input:
higher-priority maps merge recursively, and arrays and scalars replace.
Only the root values file changes; native child defaults and opaque archives
remain unchanged. Neither the caller's values nor the chart are mutated.

Validation visits each logical dependency occurrence (including aliases)
separately. Higher-level globals take precedence over compatible child
globals; nested tables merge while retaining child-only keys. This follows
[Helm 4.3.2 coalesceGlobals](https://github.com/helm/helm/blob/v4.3.2/pkg/chart/common/util/coalesce.go).
Conflicting table/scalar globals are rejected instead of being silently
skipped. Validation runs before metadata serialization or template emission.
The asynchronous compiler returns files in memory; it never writes them
to disk.

Native definitions may also declare an admitted `ValueSchema` for their
authored values. For example:

```ts
import { ChartDefinition, ValueSchema, compileChartFiles } from 'timonel';

const valuesSchema = ValueSchema.read(
  Buffer.from(
    '{"type":"object","required":["count"],"properties":{"count":{"type":"integer","minimum":0}},"additionalProperties":false}',
  ),
);
const root = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'example', version: '1.0.0' },
  values: { count: 1 },
  valuesSchema,
});

const report = await root.validate({ count: 0 });
const files = await compileChartFiles(root, { count: 0 });
```

`validate()` checks the supplied mapping (defaults when omitted) and
returns the schema validation report; without a declared schema it throws
`VALUE_SCHEMA_UNKNOWN`. The asynchronous file compiler rejects invalid
native values with `CHART_NATIVE_VALUES_BLOCKED`, even in a native-only
tree. The synchronous definition compiler rejects schema-bound definitions
with `CHART_SCHEMA_VALIDATION_REQUIRED` rather than bypassing validation.

These are authoring-time contracts, not a complete implementation of Helm
effective values. The supplied schema validates authored mappings, not
automatically coalesced upstream defaults or values introduced at deploy
time. It is not yet emitted as a native `values.schema.json` artifact.
The `ChartValues` mapping does not statically enforce schema-specific
properties; use generated values types and runtime validation.

When a dependency subtree needs schema or imported-value validation,
`import-values`, unsupported null overrides in inherited configuration,
and explicit configuration of imported charts with transitive dependencies
remain fail-closed. Unconfigured opaque imports remain supported. Compiler
traversal uses a depth limit of 128 and an occurrence limit of 10,000 for
validated dependency trees. Explicit render capabilities and full effective
values certification remain separate unfinished work.

The original compressed archive is preserved in the compiled chart file
tree. Helm may reserialize dependencies when it packages a parent chart;
byte-identical preservation inside a Helm-repacked parent is not promised.
Full package-level provenance, cdk8s synthesis, and cluster lifecycle
certification are separate gates.

See [chart sources](chart-sources.md), [chart locks](chart-lock.md) and
[Helm chart dependencies](https://helm.sh/docs/topics/charts/).
