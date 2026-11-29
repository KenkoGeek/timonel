# Chart content lock

ChartLock is Timonel's versioned content-integrity record for an imported
chart and its complete vendored dependency closure. It complements Helm's
Chart.lock, which records dependency requirements and resolved versions.

```typescript
import { ChartLock, type ResolvedChartSource } from 'timonel';

async function lockChart(source: ResolvedChartSource, archive: Uint8Array) {
  const lock = await ChartLock.create(source, archive);
  const restored = ChartLock.parse(lock.serialize());
  await restored.verify(archive);
  return restored;
}
```

For OCI sources, supply the original manifest bytes as the third argument
to create and the second argument to verify. Both the archive and manifest
digests must match the pinned source.

Schema version one records the exact root source, original chart name,
sorted dependency occurrences and the SHA-256 digest of the canonical
JSON payload excluding its digest field. Serialization has no timestamps,
credentials or trailing newline. Parsing requires the exact canonical
representation, rejects unknown or duplicate fields and checks the digest.

Dependency paths use effective aliases; locations refer to the physical
child within its parent. Packaged children retain the digest of their exact
archive bytes. Directory children use a canonical ordered array of file
paths and SHA-256 file digests. All files in the directory view contribute,
including nested provenance files. Conditions and tags do not remove
dependencies from the lock. Undeclared vendored children also contribute.

The reader rejects missing or ambiguous dependencies and repeated ancestor
name/version identities. The latter is a conservative cycle policy.
Archive admission limits and bounded closure depth and occurrence counts
apply. Physical chart views are analyzed once even when reused by aliases.

Verification is offline and rebuilds the closure from admitted bytes.
The lock does not download missing dependencies, reconstruct an archive,
verify publisher signatures or evaluate templates. It requires a complete
vendored chart and the supported canonical SemVer and portable archive
profile. Full repository and OCI interoperability remains a separate
certification concern.

References: [Helm dependency model](https://github.com/helm/helm/blob/v4.3.2/pkg/chart/v2/dependency.go),
[Helm dependency resolver](https://github.com/helm/helm/blob/v4.3.2/internal/resolver/resolver.go),
and [Helm chart loader](https://github.com/helm/helm/blob/v4.3.2/pkg/chart/v2/loader/load.go).
