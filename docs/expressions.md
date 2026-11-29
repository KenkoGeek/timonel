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
root values or caller-local bindings. Names must be qualified, and conflicting
definitions within a program are rejected. Global collisions across separate
programs and charts remain a subsequent composition concern.

The compiler accepts no raw template source. Full function families, pipeline
composition, resource/field lowering, chart-wide helper coordination, and
schema-generated values remain separate parity tasks.

## References

- [Go 1.26 template semantics](https://github.com/golang/go/blob/go1.26.0/src/text/template/doc.go)
- [Helm 4.3.2 engine](https://github.com/helm/helm/blob/v4.3.2/pkg/engine/engine.go)
- [Helm named templates](https://helm.sh/docs/chart_template_guide/named_templates/)
