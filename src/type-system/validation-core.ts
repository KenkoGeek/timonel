import { canonicalJson } from '../compiler/digest.js';
import { TimonelError } from '../contracts/diagnostics.js';
import { pointerToken, schemaRecord } from './schema-document.js';
import type { SchemaData, SchemaNode, SchemaType, SchemaConstraints } from './schema-model.js';
import type {
  ValidationCode,
  ValidationKeyword,
  ValuesValidationIssue,
} from './validation-model.js';

const MAX_CHECKS = 100_000;
const MAX_ISSUES = 256;
const MAX_POINTER_BYTES = 256 * 1024;
type TypedNode = Extract<SchemaNode, { kind: 'typed' }>;
type UnionNode = Extract<SchemaNode, { kind: 'union' }>;
type Issues = ValuesValidationIssue[];

function matches(type: SchemaType, value: SchemaData): boolean {
  switch (type) {
    case 'null':
      return value === null;
    case 'object':
      return schemaRecord(value);
    case 'array':
      return Array.isArray(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    default:
      return typeof value === type;
  }
}

// Decimal arithmetic on the shortest round-trippable representation of
// admitted ECMAScript numbers. Avoid floating-point division tolerances.
function decimal(value: number): { coefficient: bigint; exponent: number } {
  const [mantissa = '0', exponent = '0'] = value.toString().split('e');
  const fraction = mantissa.split('.')[1]?.length ?? 0;
  return { coefficient: BigInt(mantissa.replace('.', '')), exponent: Number(exponent) - fraction };
}
function multiple(value: number, divisor: number): boolean {
  const a = decimal(value),
    b = decimal(divisor);
  const base = Math.min(a.exponent, b.exponent);
  return (
    (a.coefficient * 10n ** BigInt(a.exponent - base)) %
      (b.coefficient * 10n ** BigInt(b.exponent - base)) ===
    0n
  );
}
function status(issues: Issues): 'valid' | 'invalid' | 'unknown' {
  if (issues.some((issue) => issue.code === 'VALUE_SCHEMA_VIOLATION')) return 'invalid';
  return issues.length ? 'unknown' : 'valid';
}

class Evaluator {
  #checks = 0;
  #issues = 0;
  #pointerBytes = 0;

  #tick(): void {
    if (++this.#checks > MAX_CHECKS) throw new TimonelError('VALUE_VALIDATION_LIMIT');
  }

  #issue(
    issues: Issues,
    node: SchemaNode,
    instancePointer: string,
    keyword: ValidationKeyword,
    code: ValidationCode = 'VALUE_SCHEMA_VIOLATION',
  ): void {
    if (++this.#issues > MAX_ISSUES) throw new TimonelError('VALUE_VALIDATION_LIMIT');
    const schemaPointer = node.kind === 'unknown' ? node.region.pointer : node.pointer;
    // Bound report amplification, including repeated long keys in union branches.
    this.#pointerBytes += Buffer.byteLength(instancePointer) + Buffer.byteLength(schemaPointer);
    if (this.#pointerBytes > MAX_POINTER_BYTES) throw new TimonelError('VALUE_VALIDATION_LIMIT');
    issues.push({ code, keyword, instancePointer, schemaPointer });
  }

  #union(node: UnionNode, value: SchemaData, path: string, issues: Issues): void {
    const branches: Issues[] = node.branches.map((branch) => {
      const result: Issues = [];
      this.visit(branch, value, path, result);
      return result;
    });
    const states = branches.map(status);
    const valid = states.filter((state) => state === 'valid').length;
    const unknown = states.includes('unknown');
    if (node.mode === 'allOf') {
      for (const result of branches) issues.push(...result);
      return;
    }
    if (node.mode === 'anyOf' && valid > 0) return;
    if (node.mode === 'oneOf' && valid === 1 && !unknown) return;
    if (node.mode === 'oneOf' && valid > 1) {
      this.#issue(issues, node, path, node.mode);
      return;
    }
    this.#issue(
      issues,
      node,
      path,
      node.mode,
      unknown ? 'VALUE_SCHEMA_UNKNOWN' : 'VALUE_SCHEMA_VIOLATION',
    );
  }

  #numeric(
    value: number,
    c: SchemaConstraints,
    check: (keyword: ValidationKeyword, ok: boolean) => void,
  ): void {
    if (c.minimum !== undefined) check('minimum', value >= c.minimum);
    if (c.maximum !== undefined) check('maximum', value <= c.maximum);
    if (c.exclusiveMinimum !== undefined) check('exclusiveMinimum', value > c.exclusiveMinimum);
    if (c.exclusiveMaximum !== undefined) check('exclusiveMaximum', value < c.exclusiveMaximum);
    if (c.multipleOf !== undefined) check('multipleOf', multiple(value, c.multipleOf));
  }

  #string(
    value: string,
    c: SchemaConstraints,
    check: (keyword: ValidationKeyword, ok: boolean) => void,
  ): void {
    if (c.minLength !== undefined || c.maxLength !== undefined) {
      let length = 0;
      for (const _ of value) length++;
      if (c.minLength !== undefined) check('minLength', length >= c.minLength);
      if (c.maxLength !== undefined) check('maxLength', length <= c.maxLength);
    }
    if (c.pattern !== undefined) check('pattern', new RegExp(c.pattern, 'u').test(value));
  }

  #array(
    node: TypedNode,
    value: readonly SchemaData[],
    path: string,
    issues: Issues,
    check: (keyword: ValidationKeyword, ok: boolean) => void,
  ): void {
    const c = node.constraints;
    if (c.minItems !== undefined) check('minItems', value.length >= c.minItems);
    if (c.maxItems !== undefined) check('maxItems', value.length <= c.maxItems);
    if (c.uniqueItems === true) {
      const seen = new Set<string>();
      for (const item of value) {
        this.#tick();
        const key = canonicalJson(item);
        if (seen.has(key)) {
          check('uniqueItems', false);
          break;
        }
        seen.add(key);
      }
    }
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === undefined) throw new TimonelError('VALUE_VALIDATION_INPUT');
      if (node.items === undefined)
        this.#issue(issues, node, path + '/' + i, 'items', 'VALUE_SCHEMA_UNKNOWN');
      else this.visit(node.items, item, path + '/' + i, issues);
    }
  }

  #object(
    node: TypedNode,
    value: { readonly [key: string]: SchemaData },
    path: string,
    issues: Issues,
    check: (keyword: ValidationKeyword, ok: boolean) => void,
  ): void {
    const c = node.constraints;
    const keys = Object.keys(value).sort();
    if (c.minProperties !== undefined) check('minProperties', keys.length >= c.minProperties);
    if (c.maxProperties !== undefined) check('maxProperties', keys.length <= c.maxProperties);
    const declared = new Map(node.properties.map((property) => [property.name, property]));
    for (const property of node.properties) {
      this.#tick();
      if (property.required && !Object.hasOwn(value, property.name))
        this.#issue(issues, node, path + '/' + pointerToken(property.name), 'required');
    }
    for (const key of keys) {
      this.#tick();
      const child = value[key];
      if (child === undefined) throw new TimonelError('VALUE_VALIDATION_INPUT');
      const childPath = path + '/' + pointerToken(key);
      const property = declared.get(key);
      if (property !== undefined) this.visit(property.schema, child, childPath, issues);
      else if (node.additionalProperties === false)
        this.#issue(issues, node, childPath, 'additionalProperties');
      else this.visit(node.additionalProperties, child, childPath, issues);
    }
  }

  visit(node: SchemaNode, value: SchemaData, path: string, issues: Issues): void {
    this.#tick();
    if (node.kind === 'unknown') {
      this.#issue(issues, node, path, 'coverage', 'VALUE_SCHEMA_UNKNOWN');
      return;
    }
    if (node.kind === 'never') {
      this.#issue(issues, node, path, 'falseSchema');
      return;
    }
    if (node.kind === 'union') {
      this.#union(node, value, path, issues);
      return;
    }
    if (!node.types.some((type) => matches(type, value))) {
      this.#issue(issues, node, path, 'type');
      return;
    }
    const c = node.constraints;
    const check = (keyword: ValidationKeyword, ok: boolean) => {
      if (!ok) this.#issue(issues, node, path, keyword);
    };
    if (c.enum !== undefined || c.const !== undefined) {
      const encoded = canonicalJson(value);
      if (c.enum !== undefined)
        check(
          'enum',
          c.enum.some((item) => {
            this.#tick();
            return canonicalJson(item) === encoded;
          }),
        );
      if (c.const !== undefined) check('const', canonicalJson(c.const) === encoded);
    }
    if (typeof value === 'number') this.#numeric(value, c, check);
    if (typeof value === 'string') this.#string(value, c, check);
    if (Array.isArray(value)) this.#array(node, value, path, issues, check);
    else if (schemaRecord(value)) this.#object(node, value, path, issues, check);
  }
}

/** @internal Evaluate the admitted subset inside a bounded worker. */
export function evaluateValues(root: SchemaNode, values: SchemaData): Issues {
  const issues: Issues = [];
  new Evaluator().visit(root, values, '', issues);
  return issues;
}
