import { ChartCache, CachedChart, type ChartLock, type ContentDigest } from 'timonel';
declare const lock: ChartLock;
declare const bytes: Uint8Array;
const cache = new ChartCache('/private/cache');
const digest: ContentDigest = await cache.put(lock, bytes);
const recovered: CachedChart = await cache.get(digest);
const archive: Uint8Array = recovered.readArchive();
void archive;
// @ts-expect-error Expected algorithm-prefixed digest.
await cache.get('not-a-digest');
// @ts-expect-error Only a validated lock is accepted.
await cache.put({}, bytes);
// @ts-expect-error Verified cached objects cannot be constructed by callers.
new CachedChart(lock, bytes, undefined);
// @ts-expect-error Archive content must be bytes.
await cache.put(lock, 'archive');
