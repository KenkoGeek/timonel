import { TimonelError } from '../../contracts/diagnostics.js';
import type { ReadChartArchive } from '../../importer/archive.js';
import { readSchemaDocument, schemaRecord } from '../../type-system/schema-document.js';
import type { SchemaData } from '../../type-system/schema-model.js';

const dialects = new Set([
  'http://json-schema.org/draft-07/schema#',
  'https://json-schema.org/draft-07/schema#',
  'http://json-schema.org/draft-07/schema',
  'https://json-schema.org/draft-07/schema',
]);

function blocked(): never {
  throw new TimonelError('INSPECT_SCHEMA_EXTERNAL_REFERENCE');
}

/** @internal Conservative no-external-resolution boundary for Helm's schema loader. */
export function assertOfflineSchema(bytes: Uint8Array): void {
  const { data } = readSchemaDocument(bytes);
  const pending: SchemaData[] = [data];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node)) {
      for (const item of node) pending.push(item);
    } else if (schemaRecord(node)) {
      for (const [key, value] of Object.entries(node)) {
        // Inspect all objects rather than assume that an unfamiliar keyword
        // cannot contain a schema consumed by Helm's validator.
        if (
          ['$ref', '$dynamicRef', '$recursiveRef'].includes(key) &&
          (typeof value !== 'string' || !value.startsWith('#'))
        )
          blocked();
        if ((key === '$id' || key === 'id') && typeof value === 'string') blocked();
        if (key === '$schema' && (typeof value !== 'string' || !dialects.has(value))) blocked();
        pending.push(value);
      }
    }
  }
}

/** @internal Check every schema in opaque archives, including unpacked and packaged descendants. */
export function assertOfflineArchiveSchemas(chart: ReadChartArchive): void {
  for (const file of chart.files) {
    if (file.path.split('/').at(-1) === 'values.schema.json') assertOfflineSchema(file.read());
  }
  for (const child of chart.packages) assertOfflineArchiveSchemas(child.chart);
}
