import assert from 'node:assert/strict';
import test from 'node:test';
import { TimonelError } from 'timonel';
import { IgnoreBudget, PackagingBudget } from '../../dist/compiler/packaging-budget.js';
const limit = (error: unknown) =>
  error instanceof TimonelError && error.diagnostic.code === 'CHART_ARCHIVE_LIMIT';
test('packaging budget independently bounds per-file size, total bytes and file count', () => {
  const mib = 1024 * 1024;
  assert.throws(() => new PackagingBudget().add(32 * mib + 1), limit);
  const bytes = new PackagingBudget();
  for (let i = 0; i < 4; i++) bytes.add(32 * mib);
  assert.throws(() => bytes.add(1), limit);
  const files = new PackagingBudget();
  for (let i = 0; i < 20000; i++) files.add(0);
  assert.throws(() => files.add(0), limit);
});
test('lifted ignore rules have independent count and byte budgets', () => {
  const rules = new IgnoreBudget();
  for (let i = 0; i < 100000; i++) rules.add('x');
  assert.throws(() => rules.add('x'), limit);
  const bytes = new IgnoreBudget();
  const path = 'x'.repeat(4095);
  for (let i = 0; i < 4096; i++) bytes.add(path);
  assert.throws(() => bytes.add(path), limit);
});
