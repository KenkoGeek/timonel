# Native chart definitions

`ChartDefinition` describes immutable native chart metadata, default values
and explicitly vendored dependencies. `compileChartDefinitions` produces
deterministic, relative Chart.yaml and values.yaml files in memory.

An umbrella is an authoring role, represented by Helm's application chart type.
The generated chart format is v2, even though the supported engine is Helm 4.
Use canonical SemVer for chart versions; appVersion is an ordinary string.
Chart names and aliases use portable lowercase names of at most 63 characters.

```typescript
import { ChartDefinition, compileChartDefinitions } from 'timonel';

const worker = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
  values: {
    enabled: true,
    exports: { defaults: { concurrency: 3 } },
    settings: { retries: 0 },
  },
});

const fleet = new ChartDefinition({
  kind: 'umbrella',
  metadata: { name: 'fleet', version: '1.0.0' },
  values: {
    global: { region: 'example' },
    tags: { workers: true },
    primary: { enabled: true },
  },
  dependencies: [
    {
      chart: worker,
      alias: 'primary',
      conditions: ['primary.enabled'],
      tags: ['workers'],
      importValues: ['defaults', { child: 'settings', parent: 'workerSettings' }],
    },
  ],
});

const files = compileChartDefinitions(fleet);
```

Dependencies use the child name and exact version. Repeated aliases of the same
definition share one vendored directory within their parent. Different
definitions with the same underlying name within a parent are rejected.
Dependencies retain their declaration order. Helm evaluates tag and condition
precedence, value imports and global propagation; the compiler does not
simulate those runtime semantics.

Defaults support finite numbers, safe integers, strings, booleans, null,
plain mappings and dense arrays. Values are deeply copied and frozen.
Cycles, proxies, accessors and unsupported data are rejected. The top-level
global and tags entries, if provided, must be mappings; tag values are booleans.
YAML mapping keys and string scalars are explicitly quoted, preserving their
types in YAML 1.1 and 1.2.

This stage does not create Kubernetes resources, evaluate templates, fetch
remote dependencies or produce lock files. Materializers should create a
templates/ directory for each chart, even when it is empty, so that strict
directory-based Helm lint succeeds. Resource emission, archive writing,
external dependency acquisition and locks belong to subsequent stages.

The integration test observes generated metadata and values using independent
test-only templates. It checks Helm 4.3.2 lint, client-side rendering, and
packaging followed by equivalent archive rendering. These templates are not a
public authoring escape hatch.

## References

- [Helm 4.3.2 metadata](https://github.com/helm/helm/blob/v4.3.2/pkg/chart/v2/metadata.go)
- [Helm 4.3.2 dependencies](https://github.com/helm/helm/blob/v4.3.2/pkg/chart/v2/util/dependencies.go)
- [YAML library](https://eemeli.org/yaml/)
- [node-semver](https://github.com/npm/node-semver)
