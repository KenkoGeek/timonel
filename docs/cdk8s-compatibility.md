# Native cdk8s integration and temporary compatibility bridge

The public `compileCdk8sChart()` adapter accepts a real cdk8s Chart
inside an existing App. It uses upstream synthesis and emits immutable
Helm template files in synthesis order. It creates no App, Chart, or
additional resource. Nested and sibling charts are compiled separately.

```ts
import { App, Chart } from 'cdk8s';
import { compileCdk8sChart } from 'timonel';

const app = new App();
const chart = new Chart(app, 'application');
// Add real typed constructs within this existing chart.
const files = compileCdk8sChart(chart);
```

Static strings are rendered as data, not executed as Helm actions.
Malformed or unsupported synthesized data is rejected. This adapter is
the static resource stage. The [composition compiler](chart-composition.md)
uses it for explicit native components alongside pinned external archives.
Deferred resource fields and native schema packaging remain separate stages.

## Temporary exception

The owner approved a small internal compatibility library for T034 on
2026-11-29 because the published cdk8s-plus-34 2.0.66 higher-level
declarations fail strict TypeScript consumer compilation. In particular,
the concrete Resource.resourceName getter is declared as
`string | undefined` while IApiResource declares an optional string.
With exactOptionalPropertyTypes enabled, these declarations conflict.

The bridge in `src/integrations/cdk8s/compat/` imports the pinned
package's generated Kubernetes bindings directly, without loading the
incompatible higher-level declaration module. It supplies explicit
typed Deployment and Service factories and reuses the real generated
ConfigMap and ServiceAccount classes. The factories return real
upstream ApiObject subclasses in the caller's scope; a Service must be
requested explicitly.

The bridge is internal and is not a new package export, fork, or
general replacement for cdk8s-plus. The dependency subpath is
version-specific and intentionally isolated in one module. It does not
patch installed dependencies, suppress library declaration checks, or
relax TypeScript options. These fixtures certify the supported subset,
not the complete high-level cdk8s-plus API. The public compiler adapter
remains independent of that internal bridge.

## Retirement gate

Track [upstream PR #8612](https://github.com/cdk8s-team/cdk8s-plus/pull/8612).
A merged PR alone is insufficient. Once a corrected compatible npm
release is available, verify its strict declarations, the typed
consumer tests, native resource semantics, construct ownership and
real Helm lint/template/package results. Only then replace the
temporary bridge and remove its version-specific import.

The complete PR CI matrix and native-only/mixed composition acceptance
remain required before release.
