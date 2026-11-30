import { TimonelError } from '../../contracts/diagnostics.js';
import type { ExpressionNode } from '../../contracts/expressions.js';

export type CollectionOperation =
  | 'dict'
  | 'list'
  | 'merge'
  | 'mergeOverwrite'
  | 'set'
  | 'unset'
  | 'keys'
  | 'pick'
  | 'omit'
  | 'pluck'
  | 'dig';

/** @internal A closed operation, not a caller-controlled Go function name. */
export interface CollectionNode {
  readonly kind: 'collection';
  readonly operation: CollectionOperation;
  readonly args: readonly ExpressionNode[];
  readonly keys: readonly string[];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

/** @internal Validate every operation's operand and key arity. */
export function assertCollectionShape(
  operation: unknown,
  args: number,
  keys: readonly string[],
): void {
  if (
    args > 256 ||
    keys.length > 256 ||
    keys.some(
      (key) =>
        typeof key !== 'string' ||
        key.length > 1024 ||
        Buffer.from(key, 'utf8').toString('utf8') !== key,
    )
  )
    invalid();
  const n = keys.length;
  switch (operation) {
    case 'dict':
      if (args !== n || new Set(keys).size !== n) invalid();
      return;
    case 'list':
      if (n !== 0) invalid();
      return;
    case 'merge':
    case 'mergeOverwrite':
      if (args < 2 || n !== 0) invalid();
      return;
    case 'set':
      if (args !== 2 || n !== 1) invalid();
      return;
    case 'unset':
      if (args !== 1 || n !== 1) invalid();
      return;
    case 'keys':
      if (args < 1 || n !== 0) invalid();
      return;
    case 'pick':
    case 'omit':
      if (args !== 1 || n < 1) invalid();
      return;
    case 'pluck':
      if (args < 1 || n !== 1) invalid();
      return;
    case 'dig':
      if (args !== 2 || n < 1) invalid();
      return;
    default:
      return invalid();
  }
}

/** @internal Deep copy each mutable operand, including inserted values.
 * Mutating calls receive fresh copies. Read-only projections may share data,
 * but cannot expose a mutable destination through the public operation graph.
 * All map key strings are encoded as data, never executable syntax.
 */
export function serializeCollection(
  node: CollectionNode,
  render: (value: ExpressionNode) => string,
): string {
  assertCollectionShape(node.operation, node.args.length, node.keys);
  const args = node.args.map(render);
  const keys = node.keys.map((key) => JSON.stringify(key));
  const call = (name: string, parts: readonly string[]) => '(' + [name, ...parts].join(' ') + ')';
  const copy = (arg: string) => call('mustDeepCopy', [arg]);
  const first = () => args[0] ?? invalid();
  const key = () => keys[0] ?? invalid();
  switch (node.operation) {
    case 'dict':
      return call(
        'dict',
        args.flatMap((arg, i) => [keys[i] ?? invalid(), arg]),
      );
    case 'list':
      return call('list', args);
    case 'merge':
      return call('mustMerge', args.map(copy));
    case 'mergeOverwrite':
      return call('mustMergeOverwrite', args.map(copy));
    case 'set':
      return call('set', [
        copy(first()),
        key(),
        call('index', [copy(call('dict', ['"value"', args[1] ?? invalid()])), '"value"']),
      ]);
    case 'unset':
      return call('unset', [copy(first()), key()]);
    case 'keys':
      return call('sortAlpha', [call('uniq', [call('keys', args)])]);
    case 'pick':
      return call('pick', [first(), ...keys]);
    case 'omit':
      return call('omit', [first(), ...keys]);
    case 'pluck':
      return call('pluck', [key(), ...args]);
    case 'dig':
      return call('dig', [...keys, args[1] ?? invalid(), first()]);
  }
}
