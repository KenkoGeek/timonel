# Offline chart cache

ChartCache stores verified chart archives, OCI manifests and canonical
content locks under an existing absolute private directory.

```typescript
import { ChartCache, type ChartLock } from 'timonel';

async function replay(root: string, lock: ChartLock, archive: Uint8Array) {
  const cache = new ChartCache(root);
  const digest = await cache.put(lock, archive);
  return cache.get(digest);
}
```

For OCI content, provide the original manifest bytes to put as its third
argument. The returned CachedChart exposes defensive byte copies and the
validated lock. Its JSON representation contains only lock metadata.

The archives and manifests directories use SHA-256 of original bytes as
keys. The locks directory uses the canonical ChartLock payload digest.
The filename is the lowercase hexadecimal portion of the digest.
Identical archives can be shared by distinct source locks.

The cache verifies the full dependency closure before publishing bytes
and again on retrieval. It publishes the lock last using the existing
exclusive atomic file writer. Existing content must match exactly;
corruption is rejected, never repaired automatically. Missing objects
produce a cache-miss diagnostic. No network or subprocess is required
for retrieval or publication.

Use a caller-controlled private root. Symlinks, hardlinked blobs and
nonregular files are rejected. Individual files are atomic, not the
collection as a whole. Failed writes can leave unreferenced verified
blobs; serialize competing writers to the same root. Eviction, quotas,
hostile concurrent filesystem mutation and publisher authenticity are
outside this contract.

The offline regression runs a separate read-only Node process with
network permission denied on runtimes supporting that permission.
Older runtimes still run the functional cache tests. Node's permission
model also disables fsync, so publication is tested separately without
weakening the atomic writer.

See [Node filesystem APIs](https://nodejs.org/api/fs.html) and
[Node permissions](https://nodejs.org/api/permissions.html).
