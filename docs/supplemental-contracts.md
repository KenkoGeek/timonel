# Supplemental values contracts

SupplementalContract supplies an explicit authoring schema for a region
that the original imported chart leaves unconstrained or for a missing
values schema. It does not rewrite the original chart, lock or schema.

```typescript
import { SupplementalContract, generateTypes, type ImportedChart } from 'timonel';

async function configure(chart: ImportedChart) {
  const contract = SupplementalContract.read(
    '/properties/feature',
    new TextEncoder().encode('{"type":"boolean"}'),
  );
  const view = chart.withContracts([contract]);
  const generated = generateTypes(view);
  const report = await view.validate({ feature: true });
  return { generated, report };
}
```

The target is a schema JSON Pointer, not an instance path. An empty
pointer addresses the root. A shared local definition is contracted
at every admitted occurrence. Supply all contracts together against
the original schema. Duplicate or unused targets are rejected.

Each supplemental schema must have complete coverage of the supported
profile. Unknown regions not covered by a contract remain blocked.
Known upstream constraints cannot be replaced. Unsupported assertions,
unresolved references and recursive regions remain blocked because their
original semantics are not established. Changes inside an exclusive
oneOf branch are rejected to preserve upstream exclusivity.

The original schema digest remains unchanged. The new authoring view
records sorted supplemental target and digest evidence. Generation and
runtime validation use the same immutable derived schema. Preserve
supplemental documents separately and explicitly reapply them after
offline replay: they are not included in the chart content lock.

Composition limits include 128 contracts, 1 MiB aggregate supplemental
document bytes, 20,000 expanded nodes, depth 64 and 256 KiB of pointer
bytes. The caller remains responsible for validating the original
chart with certified Helm. These contracts do not load remote schemas,
infer types from defaults or guarantee compatibility with opaque
template behavior. Mixed named and additional properties retain the
conservative TypeScript representation documented in value-types.md.

See [Draft 7 validation](https://json-schema.org/draft-07/draft-handrews-json-schema-validation-01),
[generated declarations](value-types.md) and [runtime validation](value-validation.md).

## Imported fixture certification

The end-to-end supplemental contract tests also use the four exact
declaration profiles from the imported values certification fixtures:
supported, partial, missing and contracted. They import original chart
archives, compare generated declarations and digests, validate explicit
values, preserve archive and lock identity, and replay cached charts
after deleting the original archive. A missing schema can receive a
complete root contract. Supplementing one unconstrained property in a
partial schema does not resolve its other unknown regions.

Certified Helm renders the supported and originally schema-less charts
using validated values. The partial fixture contains an external
reference and is deliberately not rendered by Helm: its schema loader
may access external origins. No schema validation bypass is used.
