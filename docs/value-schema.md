# Values schema coverage

ValueSchema reads a restricted JSON Schema Draft 7 profile from exact
UTF-8 bytes. It records source SHA-256, an immutable typed node tree and
explicit coverage gaps. It is not a runtime values validator.

```typescript
import { ValueSchema, type CachedChart } from 'timonel';

async function inspectSchema(chart: CachedChart) {
  return ValueSchema.fromArchive(chart.readArchive(), chart.lock.source.digest);
}
```

The archive reader reuses bounded chart admission. A cached chart has
already passed lock verification. Schema reading does not establish
publisher authenticity or verify an OCI manifest independently.

The supported profile includes explicit primitive and collection types,
nullable types, declared properties, required fields, additional property
schemas, homogeneous array items, standalone anyOf, oneOf and allOf,
and retained scalar and collection refinements. Use the bounded
`validateValues()` API for runtime evaluation of admitted values.
Canonical JSON equality is used to reject duplicate enum members.

Only same-document JSON Pointer references to recognized schema positions
are resolved. Scoped identifiers, recursion, remote or file references,
unsupported dialects and unsupported assertion combinations produce
unknown regions. No external loader is invoked. Open object and array
regions are unknown rather than permissive authoring types. A missing
schema is explicitly unknown; no defaults-based inference is performed.

Malformed JSON, duplicate keys, malformed supported constraints and
admission-limit violations are rejected. Limits are 1 MiB, 20,000 data
or expanded schema nodes and depth 64. Unknown regions require a
validated supplemental contract before configuration. Do not pass an
unreviewed imported schema to Helm merely because the reader returned
a coverage result: Helm has its own external reference loaders.

References: [JSON Schema Draft 7 core](https://json-schema.org/draft-07/draft-handrews-json-schema-01),
[validation](https://json-schema.org/draft-07/draft-handrews-json-schema-validation-01),
and [Helm schema loader](https://github.com/helm/helm/blob/v4.3.2/pkg/chart/common/util/jsonschema.go).

## Generated declarations for native charts

`generateValuesTypes(schema)` emits a deterministic declaration and
its digest. Persist the declaration in your authoring project and import
the generated `Values` type. Object roots use a type alias, not an
augmentable interface, allowing a schema-generated closed object type
to be passed directly as `ChartValues` without an index-signature cast.

For example, for a closed schema requiring a string message and a
nonnegative integer count, the generated type can be used as follows:

```typescript
import { ChartDefinition, ValueSchema, valuesRef } from 'timonel';
import type { Values } from './values.js';

const schema = ValueSchema.read(
  Buffer.from(
    JSON.stringify({
      type: 'object',
      additionalProperties: false,
      required: ['message', 'count'],
      properties: {
        message: { type: 'string' },
        count: { type: 'integer', minimum: 0 },
      },
    }),
  ),
);
const defaults: Values = { message: 'worker', count: 0 };
const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
  values: defaults,
  valuesSchema: schema,
});
const message = valuesRef<Values>().field('message');
```

A generated TypeScript type is a structural authoring contract, not
proof of integer ranges, exact object membership, regular-expression
constraints or oneOf exclusivity. Mixed objects with declared keys and
typed additional properties retain their named contract conservatively;
a broad index signature would misrepresent JSON Schema. Validate
the concrete data at runtime. Missing and unsupported regions must
not be replaced with permissive types.

The HC03 authoring regression compares a native chart and independently
authored Helm reference with repeated aliases, globals, compile-time
overlays, deployment overrides, optional values and refinements.
The compiler merges authored maps, replaces scalars and arrays, and
preserves explicit null in its authored values file. Helm may remove
null-valued keys during coalescence; a required nullable field is not
guaranteed to survive as an effective value. The differential fixture
checks actual parsed effective values with a test-only probe.

The ten negative cases compare Timonel's authoring-time rejection,
explicit effective-values validation, native packaged-schema rejection and
Helm's independent reference chart. Complete admitted native schema
documents are preserved in the artifact and enforced by Helm.

For validation before synthesis or registration, pass an explicit
`helmExecutable` to compile, buildArtifact or rigChart. Metadata-only
validation uses certified Helm 4.3.2 without evaluating chart
templates. It covers globals, aliases, enabled dependencies, imports and
null processing using the actual Helm engine. Baked overlays and
deployment-time values files can differ; see
[chart composition](chart-composition.md#explicit-effective-values-validation).
Mixed trees with complete original offline-compatible schemas are also
admitted to the explicit effective gate. Incomplete or supplemental
imported contracts fail closed; their reconciliation remains a separate gate.
Multi-document values support is T101.
