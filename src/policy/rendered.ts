import { isAlias, isMap, isScalar, isSeq, parseAllDocuments, type YAMLMap } from 'yaml';
import { TimonelError } from '../contracts/diagnostics.js';

export const MAX_RENDER_BYTES = 16 * 1024 * 1024;
const MAX_DOCUMENTS = 10_000;
const MAX_NODES = 250_000;
const MAX_DEPTH = 128;

export type RenderedDocument =
  | { readonly document: number; readonly kind: 'resource'; readonly resource: YAMLMap }
  | { readonly document: number; readonly kind: 'invalid' | 'unsupported' };

function limit(): never {
  throw new TimonelError('POLICY_RENDER_LIMIT');
}

// Never expand YAML aliases or convert the whole manifest to JS objects.
// The rules consume only explicitly inspected AST fields.
function supported(root: unknown, budget: { nodes: number }): boolean {
  const stack: { node: unknown; depth: number }[] = [{ node: root, depth: 0 }];
  while (stack.length) {
    const entry = stack.pop();
    if (!entry) break;
    if (++budget.nodes > MAX_NODES || entry.depth > MAX_DEPTH) limit();
    const { node, depth } = entry;
    if (node === null || node === undefined) continue;
    if (isAlias(node)) return false;
    if (isScalar(node)) {
      if (node.tag !== undefined) return false;
      continue;
    }
    if (isMap(node)) {
      if (node.tag !== undefined) return false;
      const keys = new Set<string>();
      for (const pair of node.items) {
        if (
          !isScalar(pair.key) ||
          pair.key.tag !== undefined ||
          typeof pair.key.value !== 'string' ||
          pair.key.value === '<<' ||
          keys.has(pair.key.value)
        )
          return false;
        keys.add(pair.key.value);
        if (keys.size > MAX_NODES) limit();
        stack.push({ node: pair.value, depth: depth + 1 });
      }
    } else if (isSeq(node)) {
      if (node.tag !== undefined) return false;
      for (const child of node.items) stack.push({ node: child, depth: depth + 1 });
    } else return false;
    if (stack.length + budget.nodes > MAX_NODES) limit();
  }
  return true;
}

/** @internal Admit bounded read-only YAML evidence; never expose parser exceptions or payloads. */
export function readRenderedDocuments(source: string): readonly RenderedDocument[] {
  if (Buffer.byteLength(source, 'utf8') > MAX_RENDER_BYTES) limit();
  let docs;
  try {
    docs = parseAllDocuments(source, {
      strict: true,
      uniqueKeys: true,
      schema: 'core',
      version: '1.2',
      merge: false,
      intAsBigInt: true,
    });
  } catch (error) {
    if (error instanceof RangeError) limit();
    throw new TimonelError('POLICY_RENDER_INVALID');
  }
  if (docs.length > MAX_DOCUMENTS) limit();
  const budget = { nodes: 0 };
  const output: RenderedDocument[] = [];
  for (const [index, doc] of docs.entries()) {
    const document = index + 1;
    if (doc.errors.length) {
      output.push({ document, kind: 'invalid' });
      continue;
    }
    if (
      doc.warnings.length ||
      doc.directives.yaml.version !== '1.2' ||
      !supported(doc.contents, budget)
    ) {
      output.push({ document, kind: 'unsupported' });
      continue;
    }
    const root = doc.contents;
    if (root === null || (isScalar(root) && root.value === null && root.source === '')) continue;
    if (!isMap(root)) output.push({ document, kind: 'invalid' });
    else output.push({ document, kind: 'resource', resource: root });
  }
  return output;
}
