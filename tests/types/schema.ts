import { ValueSchema, type SchemaNode, type ContentDigest } from 'timonel';
declare const bytes: Uint8Array;
declare const digest: ContentDigest;
const schema = ValueSchema.read(bytes);
const root: SchemaNode = schema.root;
if (root.kind === 'typed') {
  const types = root.types;
  void types;
  // @ts-expect-error Schema nodes are immutable.
  root.types.push('string');
}
if (root.kind === 'unknown') {
  // @ts-expect-error Unknown nodes do not expose typed properties.
  void root.properties;
}
await ValueSchema.fromArchive(bytes, digest);
// @ts-expect-error Schema admission expects bytes, not untyped objects.
ValueSchema.read({ type: 'string' });
// @ts-expect-error Provenance is immutable.
schema.provenance = { kind: 'missing' };
// @ts-expect-error Admission result cannot be directly constructed.
new ValueSchema({ kind: 'missing' }, root, []);
