# Imported values schema coverage

ValueSchema reads a restricted JSON Schema Draft 7 profile from exact
UTF-8 bytes. It records source SHA-256, an immutable typed node tree and
explicit coverage gaps. It is not a runtime values validator.

```typescript
import { ValueSchema, type CachedChart } from 'timonel';

async function inspectSchema(chart: CachedChart) {
  return ValueSchema.fromArchive(
    chart.readArchive(),
    chart.lock.source.digest,
  );
}
```

The archive reader reuses bounded chart admission. A cached chart has
already passed lock verification. Schema reading does not establish
publisher authenticity or verify an OCI manifest independently.

The supported profile includes explicit primitive and collection types,
nullable types, declared properties, required fields, additional property
schemas, homogeneous array items, standalone anyOf, oneOf and allOf,
and retained scalar and collection refinements. Their runtime evaluation
is a separate task. Canonical JSON equality is used to reject duplicate
enum members.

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
