import type { Expression } from 'timonel';
export interface FunctionCase {
  readonly name: string;
  readonly expression: Expression<unknown>;
  readonly reference: string;
}
