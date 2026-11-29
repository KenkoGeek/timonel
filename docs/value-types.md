# Generated values declarations

Generate deterministic TypeScript declaration source from an admitted
ValueSchema with generateValuesTypes. The result includes the declaration
digest and schema coverage evidence.

```typescript
import { generateValuesTypes, ValueSchema } from 'timonel';

const schema = ValueSchema.read(
  new TextEncoder().encode('{"type":"object","additionalProperties":false}'),
);
const generated = generateValuesTypes(schema);
```

The generated module exports Values as an interface for plain object
roots, or a type alias for other shapes. Required and optional fields,
nullable types, readonly collections, scalar literal refinements and
union/intersection shapes are preserved. Unknown nodes become never.
Unknown branches in oneOf or allOf block that union/intersection.
Open object regions never receive a permissive index signature.

For mixed named and additional properties, TypeScript cannot express
an index signature that excludes only the named keys. The generator
conservatively emits the named fields. Compound enum and const
constraints, numerical refinements, exclusive oneOf matching and
exact object membership require runtime validation. In particular,
TypeScript structural assignability does not enforce closed objects
in every assignment. Generation is not a certificate of valid values.

No arbitrary schema annotations become executable TypeScript.
Output is bounded and no files or network requests are made by the
generator. The consumer must compile the generated declarations.

See [TypeScript object types](https://www.typescriptlang.org/docs/handbook/2/objects.html)
and [everyday types](https://www.typescriptlang.org/docs/handbook/2/everyday-types.html).

## Imported values certification fixtures

The fixtures under tests/fixtures/importer/values-types cover supported,
partially supported, missing and supplemented schemas. The corresponding
consumer in tests/types/imported-values.ts compiles against byte-exact
generated declarations. Schema tests regenerate and compare all four
artifacts and their SHA-256 digests, then exercise representative runtime
acceptance and rejection cases.

Prettier excludes only these generated declaration fixtures because
reformatting would change the evidence bytes. The schema JSON inputs,
handwritten tests and implementation remain subject to formatting.
The generated declarations remain subject to TypeScript compilation
and linting. Regenerate them when intentionally changing the generator,
rather than editing the expected output manually.
