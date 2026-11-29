import { ChartLock, ResolvedChartSource, type LockedDependency } from 'timonel';
declare const source: ResolvedChartSource;
declare const bytes: Uint8Array;
const lock = await ChartLock.create(source, bytes);
const parsed = ChartLock.parse(lock.serialize());
const dependencies: readonly LockedDependency[] = parsed.dependencies;
await parsed.verify(bytes);
// @ts-expect-error Dependencies cannot be modified.
dependencies.push(dependencies[0]);
// @ts-expect-error Archive bytes must not be a string.
await parsed.verify('archive');
// @ts-expect-error Lock digest is immutable.
parsed.digest = 'sha256:invalid';
