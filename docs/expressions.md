# Deferred Helm expressions

The expression API constructs an immutable syntax tree at authoring time.
Helm evaluates it at render time. A declared values type describes the
expected contract; it does not validate external overrides. Schema validation
and resource-level emission are separate compiler stages.

Use explicit field selection rather than treating a deferred expression as a
JavaScript primitive. Field names are escaped as data. The initial function
set includes equal, not, and, or, upper, lower and empty.

```typescript
import { Expression, Template, TemplateHelper, compileTemplateProgram, valuesRef } from 'timonel';

interface Values {
  enabled: boolean;
  workers: readonly { name: string }[];
}

const values = valuesRef<Values>();
const worker = new TemplateHelper<{ name: string }>('fleet.worker', (argument) => [
  Template.emit(Expression.upper(argument.field('name'))),
]);

const program = compileTemplateProgram([
  Template.when(values.field('enabled'), [
    Template.range(values.field('workers'), (item) => [worker.invoke(item)]),
  ]),
]);
```

The program separates top-level named definitions from its body. For standalone
top-level output, serializeTemplates concatenates both. Emit actions render
JSON values, one per line; they are fragments for subsequent resource lowering,
not a complete Kubernetes manifest API.

Range callbacks receive the element and numeric array index or string map key.
With callbacks receive the nonempty scope. Callbacks run once at authoring time.
Conditions, collection traversal and functions execute in Helm. Escaped lexical
references are rejected during compilation.

Helpers accept one explicit expression argument; use an object for multiple
named inputs. Their argument type is checked by TypeScript. The runtime
boundary checks expression authenticity and argument count, not the erased
generic type or external values schema. Helpers cannot implicitly capture
root values or caller-local bindings. Names must be qualified. Standalone
programs reject conflicting names within the program; native chart
compilation also checks exact helper ownership across the native tree.

The compiler accepts no raw template source. General resource/field IR,
full function families, pipelines and dynamic template operations remain
separate parity gates.

## Native helpers and library charts

Declare a helper on its owning ChartDefinition using its branded definition.
A library has definitions, not independently rendered resources.

```typescript
import { App, Chart } from 'cdk8s';
import { KubeConfigMap } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  ChartDefinition,
  Component,
  Expression,
  Template,
  TemplateHelper,
  bindConfigMapHelper,
  bindConditionalConfigMapData,
  conditionResource,
  compileChartFiles,
  literal,
  valuesRef,
} from 'timonel';

type Values = { enabled: boolean; message: string };
const values = valuesRef<Values>();
const helper = new TemplateHelper<string>('shared.message', (arg) => [
  Template.let(Expression.upper(arg), (text) => [Template.emit(text)]),
]);
const shared = new ChartDefinition({
  kind: 'library',
  metadata: { name: 'shared', version: '1.0.0' },
  helpers: [helper.definition()],
});
const root = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
  dependencies: [{ chart: shared }],
  values: { enabled: true, message: 'worker' },
});
const resources = new Chart(new App(), 'worker');
const config = new KubeConfigMap(resources, 'config', {
  data: { result: 'placeholder', choice: 'placeholder' },
});
bindConfigMapHelper(config, 'result', helper, values.field('message'));
bindConditionalConfigMapData(
  config,
  'choice',
  values.field('enabled'),
  values.field('message'),
  literal('fallback'),
);
conditionResource(config, values.field('enabled'));
const files = await compileChartFiles(root, undefined, [
  new Component({ id: 'worker', chart: root, resources }),
]);
```

Native helper definitions are emitted in compiler-owned
`templates/_timonel-helpers.tpl` files. Logical qualified names must
be unique across distinct native chart owners. Repeated placements of
the same definition reuse the same emitted names. Stable native names
use a reserved prefix and a SHA-256 of the logical name. References
are matched by exact owned helper identity, not by strings. The helper
receives the explicit caller argument, including a child chart's own
values when provided. A disabled dependency does not supply its helpers;
an executed missing invocation fails in Helm. Opaque imported templates
remain trusted code; deliberate redefinition of the reserved namespace
by an imported chart is not certified or prevented by this boundary.

`Template.let(value, callback)` introduces a read-only lexical variable.
Array and map ranges check the runtime collection kind before binding
typed elements or keys. A missing or null collection retains Helm's
empty-branch behavior. A wrong collection kind fails rendering. These
checks do not validate every element's schema or field refinement.
Nested callbacks may refer to outer owned bindings; leaked references
are rejected at compile time. `Template.block(defaultHelper, argument,
replacementHelper?)` models a named block with explicit typed replacement.
Go's block is define plus template invocation. Timonel selects an explicit
replacement by identity and lowers it as a named invocation, avoiding
implicit name shadowing and Helm load-order-dependent overrides.
This is an explicit block-composition profile, not certification of
arbitrary dynamic Go-template redefinition.

Resource conditions require a boolean result; conditional ConfigMap
data bindings require strings in their selected branch. Suppressed
resources still undergo normal synthesis and admission. Output delimiters
are inside resource conditions, so omitted resources do not leave empty
YAML documents. Helper output is included as a string, with JSON escaping,
not re-evaluated as a template. General resource collections, arbitrary
field types, schema-bound helper output, assignment and break/continue
remain separate T096-T098/T089 parity work.

## References

- [Go 1.26 template semantics](https://github.com/golang/go/blob/go1.26.0/src/text/template/doc.go)
- [Helm 4.3.2 engine](https://github.com/helm/helm/blob/v4.3.2/pkg/engine/engine.go)
- [Helm named templates](https://helm.sh/docs/chart_template_guide/named_templates/)

## Typed Helm function profiles and context

Use helmFunction with a registered signature and Expression.pipe for
a Go pipeline (the preceding value becomes the last argument).
HelmMaps provides structured dictionary creation, copy-on-mutation
merge/set/unset, and sorted unique keys. helmList constructs deferred
lists. Unknown results remain unknown; authoring types do not validate
every external values override.

HelmContext exposes release, chart, capabilities, template, subchart
and file references. File access is restricted to assets/ with a
closed glob grammar. Helpers cannot implicitly capture root context.
Date operations are contextual and reject unsupported epoch kinds;
convert numeric values explicitly with int64 where necessary.
Formatting and host-dependent operations are not universally
deterministic. Arbitrary tpl, direct mutation, network and clock
functions are not exposed through helmFunction.

Sequence expansion is bounded and requires literal counts. Expression
lowering limits depth to 128, visited nodes to 10,000 and generated
source to 1 MiB per expression. The differential fixtures certify
specific signatures, not every upstream overload or runtime refinement.
Full atomic parity remains a release gate under T095, T098 and T099.
