# Runtime values validation

Use validateValues with an admitted ValueSchema and JSON-compatible
values. The asynchronous result is an immutable versioned diagnostic
report with an outcome, exit code, schema provenance and issues.

```typescript
import { ValueSchema, validateValues } from 'timonel';

const schema = ValueSchema.read(new TextEncoder().encode(
  '{"type":"object","properties":{"port":{"type":"integer","minimum":1}},"required":["port"],"additionalProperties":false}',
));
const result = await validateValues(schema, { port: 8080 });
if (!result.valid) {
  throw new Error('Values validation did not succeed.');
}
```

The supported profile evaluates explicit types, required properties,
additional property schemas, numeric bounds, decimal multipleOf,
Unicode string lengths, patterns, homogeneous arrays, uniqueness,
property counts, enum, const and standalone logical combinations.
An unknown configured region blocks acceptance. An uncertain oneOf
cannot establish exclusive matching. A proven anyOf branch can pass.

Reports include instance and schema JSON Pointers, not instance values.
Property names are visible in pointers; treat reports as potentially
sensitive when names contain confidential information. The validator
does not coerce values, invoke getters or apply defaults.

The input admission budget is 1 MiB of conservatively accounted data,
20,000 nodes and depth 64. Evaluation uses a worker with a five-second
deadline, V8 heap resource limits, 100,000 checks, 256 findings and
256 KiB of accumulated diagnostic pointer bytes. Exceeding a limit
blocks acceptance. Worker limits are not a process-wide memory quota;
callers should bound concurrent validation requests.

The implementation uses decimal arithmetic on the shortest round-trip
representation of admitted ECMAScript numbers. It does not support
arbitrary-precision JSON number inputs. Regular expressions use the
ECMAScript Unicode dialect and may differ from other engines.

The validator is not a replacement for Helm's merged-values schema
validation. It does not merge chart defaults, contact reference
loaders or execute templates. Unknown coverage is deliberately stricter
than ordinary JSON Schema permissiveness. The supported profile was
compared against certified Helm 4.3.2 using 28 acceptance scenarios.

References: [Draft 7 validation](https://json-schema.org/draft-07/draft-handrews-json-schema-validation-01),
[Helm schema loader](https://github.com/helm/helm/blob/v4.3.2/pkg/chart/common/util/jsonschema.go),
[Node workers](https://nodejs.org/api/worker_threads.html).
