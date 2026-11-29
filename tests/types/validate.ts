import { validateValues, type ValueSchema, type ValuesValidationReport } from 'timonel';
declare const schema: ValueSchema;
declare const data: unknown;
const result: ValuesValidationReport = await validateValues(schema, data);
const valid: boolean = result.valid;
void valid;
// @ts-expect-error Schema must be admitted by ValueSchema.
await validateValues({ type: 'string' }, data);
// @ts-expect-error Diagnostic findings are immutable.
result.issues.push(result.issues[0]);
// @ts-expect-error Result status is immutable.
result.valid = false;
