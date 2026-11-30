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
const files = await compileCdk8sChart(chart);
```

Static strings are rendered as data, not executed as Helm actions.
Malformed or unsupported synthesized data is rejected. This adapter is
the native resource stage. The [composition compiler](chart-composition.md)
uses it for explicit native components, independently of imported archives.
ConfigMap string fields support explicit deferred bindings. General deferred
resource fields and native runtime schema packaging remain separate stages.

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

## Strict resource admission

The asynchronous compiler uses the captured upstream chart synthesis
implementation, preserving construct ownership, validation and dependency
ordering. Generic ApiObject instances, unregistered resource subclasses,
changed serializers, untyped JSON patches and mismatched or duplicate
resource identities are rejected.

Use `defineCustomResource(GeneratedResource, { apiVersion, kind, schema })`
to bind a generated direct ApiObject subclass to a complete, closed
`ValueSchema` describing its synthesized resource, including metadata.
The returned factory preserves the generated constructor's input and
output types. Admission is instance-specific. Schema validation runs
after synthesis with the existing bounded worker; incomplete or unsupported
schemas and invalid resource data fail closed.

The pinned generated bindings contain some arbitrary-JSON fields.
ControllerRevision, StorageVersion, CustomResourceDefinition, DeviceClass,
ResourceClaim and ResourceClaimTemplate (including list variants) require
an explicit schema-backed constructor instead of the implicit built-in
admission. Untyped managed fields are rejected. T085 adds [versioned built-in
authoring profiles](kubernetes-schemas.md); T087 expands structural CRD
schema coverage. Generated classes
and author-supplied schemas are trusted code/contracts, not a sandbox.
This boundary does not certify all Kubernetes schemas, admission webhooks,
controller behavior or CRD installation. The current supported custom
resource profile uses complete Draft 7-compatible schemas; unsupported
Kubernetes-specific schema extensions fail closed.

## Native-only deferred ConfigMap fields

Use the existing generated ConfigMap in a caller-owned chart, then register
a typed expression for a declared string data key:

```ts
import { App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import { bindConfigMapData, compileCdk8sChart, Expression, valuesRef } from 'timonel';

const app = new App();
const chart = new Chart(app, 'worker');
const config = new KubeConfigMap(chart, 'configuration', {
  data: { profile: 'placeholder' },
});
const values = valuesRef<{ profile: string }>();
bindConfigMapData(config, 'profile', Expression.upper(values.field('profile')));
const files = await compileCdk8sChart(chart);
```

Associate that chart with a native ChartDefinition through Component, including
default values and an optional ValueSchema. Bindings do not change the
construct's original data or create extra resources. The compiled template
checks the expression result at Helm render time and serializes strings as
JSON-compatible YAML data, including empty strings, embedded newlines and
literal template delimiters. Missing keys, duplicate bindings, unsupported
resources, unowned expressions and escaped lexical bindings fail closed.
A child chart's expressions use its own Helm values context.

The native-only integration fixture compiles a root and a native child without
an imported chart, verifies deterministic file and artifact evidence, exercises
the child condition and multiple value contexts, and performs real Helm
lint/template/package. A schema-backed Widget custom resource is rendered
alongside native Kubernetes resources. This is client-side render evidence,
not installation or lifecycle evidence for the CRD definition. It does not
certify general resource field expressions, all structural Kubernetes schemas
or full Helm runtime values schema enforcement; those have separate gates.

## Conditional resources and native helper bindings

Use `conditionResource(resource, condition)` to omit an existing typed
resource at Helm render time. The condition must be a boolean expression;
the resource still undergoes synthesis and admission even when omitted.
For existing ConfigMap string data, `bindConditionalConfigMapData` selects
one of two string expressions, and `bindConfigMapHelper` emits the text
of an explicitly declared native helper. Helper-aware compilation uses
`compileChartFiles` with native chart components and declarations;
standalone `compileCdk8sChart` has no chart-wide helper registry and
rejects helper invocations. See [deferred expressions](expressions.md).
