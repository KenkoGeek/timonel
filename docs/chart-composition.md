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
raw-template API. The synchronous metadata-only entry point
`compileChartDefinitions` does not synthesize resources or admit imported
archives. The asynchronous compiler below combines actual cdk8s resources
and pinned external archives. Global helper collision checks and port
payload resolution remain separate stages.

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
is an internal compiler stage, not a user-supplied emitter. `compileChartDefinitions` is native-only
and rejects mixed trees rather than returning an incomplete chart.

Explicit imported values must satisfy the admitted schema or supplemental
contract. Unconfigured opaque imports may have incomplete schema coverage.

## Compose actual native resources

Associate an existing cdk8s chart with the exact native definition using a
`Component`. Pass the associations through `CompileOptions.components`
or as the third argument of `compileChartFiles`. The same compile options
are accepted by `buildArtifact` and `rigChart`; a CLI project entry may
return `components` in its `RigDefinition`.

```ts
import { App, Chart } from 'cdk8s';
import { CapabilityProfile, ChartDefinition, Component, compile } from 'timonel';

const app = new App();
const resources = new Chart(app, 'worker');
// Define real typed constructs in resources before compiling.
const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
});
const components = [new Component({ id: 'worker', chart, resources })];
const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
const result = await compile(chart, { capabilities, components });
```

Definitions must be reachable from the root by object identity. Duplicate
component IDs, definitions or resource chart associations, and components
with declared ports are rejected; no bindings are silently ignored. A
library chart cannot own native resources. The component list is copied
before asynchronous work; the caller must keep its construct trees stable
until the operation settles. Construct synthesis executes trusted author
code and is not a sandbox.

Each native definition is synthesized once per compilation, with its files
copied into each physical placement. A nested cdk8s chart must be associated
explicitly; it is not silently included in its parent's output. Multiple
enabled aliases of a static native resource chart can produce conflicting
Kubernetes identities: names are not automatically rewritten, and
`inspect` checks the rendered output. Imported archives remain opaque.
The compiler bounds physical traversal to 10,000 chart occurrences and
depth 128, including native-only shared dependency graphs.

The mixed integration fixture exercises native Deployments, Services,
ConfigMaps and ServiceAccounts, nested native charts and a pinned OCI
dependency with repeated aliases, separately authored values and literal
template-looking strings. It compares rendered resource objects, verifies
every registered file digest and original OCI manifest, and checks the
CLI's registry result against the library artifact.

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
properties. Use the type alias produced by
[generateValuesTypes](value-schema.md) for schema-derived defaults and
`valuesRef<Values>()`, and runtime validation for refinements and exact
membership. Authored null is not a guarantee of effective Helm null:
Helm can remove a key during coalescence, including a required nullable
property. Native packaged schema enforcement (T083) remains separate.

When a dependency subtree needs schema or imported-value validation,
`import-values`, unsupported null overrides in inherited configuration,
and explicit configuration of imported charts with transitive dependencies
remain fail-closed. Unconfigured opaque imports remain supported. Compiler
traversal uses a depth limit of 128 and an occurrence limit of 10,000 for
validated dependency trees. Full effective values certification remains
separate unfinished work.

## Explicit render capabilities

Use the pure chart-file compiler with a declared client-side Helm profile:

```ts
import { CapabilityProfile, ChartDefinition, compile } from 'timonel';

const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'example', version: '1.0.0' },
  values: { count: 1 },
});
const capabilities = new CapabilityProfile({
  kubeVersion: '1.35.0',
  apiVersions: ['example.com/v1/Widget'],
});
const result = await compile(chart, { capabilities, overlay: { count: 2 } });
const flags = result.capabilities.templateArgs();
```

The immutable profile binds the declared Kubernetes version (including
supported SemVer suffixes), sorted unique additional API entries, and
pinned Helm 4.3.2 release and source revision to a canonical SHA-256
fingerprint. Additional entries augment Helm's built-in client-side API
set; they do not replace it or prove a cluster supports those APIs.
`templateArgs()` returns an argument vector for client-only Helm template
execution, not a shell command or a cluster discovery operation. The
engine adapter separately verifies the binary. Profiles are closed value
objects: subclass construction and forged or proxied profiles are rejected;
argument vectors and the profile class and prototype are frozen. This is
not a sandbox for arbitrary JavaScript executing in the same process.

`compile()` snapshots and validates the root overlay, returns sorted
chart files in memory, and retains the profile without substituting
render-time capabilities in the chart. Changing the profile changes its
fingerprint, not the chart files for stable construct inputs. It synthesizes
explicit native components but does not publish a BuildArtifact or implement
complete Voyage-level binding resolution.

See the pinned
[Helm capabilities implementation](https://github.com/helm/helm/blob/v4.3.2/pkg/chart/common/capabilities.go)
and
[client-side install behavior](https://github.com/helm/helm/blob/v4.3.2/pkg/action/install.go).

The original compressed archive is preserved in the compiled chart file
tree. Helm may reserialize dependencies when it packages a parent chart;
byte-identical preservation inside a Helm-repacked parent is not promised.
Full package-level provenance, deferred native resource authoring and
cluster lifecycle certification are separate gates.

See [chart sources](chart-sources.md), [chart locks](chart-lock.md),
[build artifacts](build-artifact.md), and
[Helm chart dependencies](https://helm.sh/docs/topics/charts/).
