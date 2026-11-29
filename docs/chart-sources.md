# Chart sources and content pins

The source contract distinguishes local project-relative paths, HTTPS Helm
repositories and OCI registry references. Local sources accept an optional
exact version; repository sources require an explicit version or SemVer range.
OCI sources require an explicit version selector, manifest digest, or both.
The archive digest is optional on the initial request.

```typescript
import type { ChartSource } from 'timonel';

const local: ChartSource = {
  kind: 'local',
  path: 'charts/worker.tgz',
};

const repository: ChartSource = {
  kind: 'repository',
  repository: 'https://charts.example.invalid',
  name: 'worker',
  version: '^1.2.0',
};

const oci: ChartSource = {
  kind: 'oci',
  reference: 'oci://registry.example.invalid/team/worker',
  version: '1.2.3',
};
```

ResolvedChartSource.resolve accepts source-scoped catalog candidates. It
selects the highest matching semantic version for an explicit range,
rejects ambiguity at the selected precedence, and never silently falls
back from a missing exact canonical version. Build metadata is preserved
for exact matching. The resolved source contains the exact selected version
and archive digest, plus the separate manifest digest for OCI. Replay
uses that exact pinned reference rather than resolving the original range.

The verify method checks the original archive bytes against the archive
digest and, for OCI, requires the original manifest bytes and checks the
manifest digest separately. All digests use lowercase algorithm-prefixed
SHA-256. Credentials, URL query strings, fragments and embedded OCI tags
are not accepted in source references. Paths are validated syntactically
against the portable project-relative path policy.

The resolver is pure and performs no network or filesystem operations.
It does not establish catalog authenticity, validate OCI descriptor
relationships, verify signatures, validate archive metadata or extract
archives. These are acquisition responsibilities. The acquisition adapter
must establish source provenance, enforce explicit network authorization
and validate the selected metadata and content. A local directory still
requires a safe acquisition and archive representation. A digest pin alone
does not establish trust. Full external composition and offline cache
certification are separate stages.

## Remote discovery

The internal discovery adapter obtains repository candidates from the
authenticated origin index and OCI candidates from manifests and their
digest-verified configuration blobs. Exact OCI versions use direct tag
lookup, with Helm's plus-to-underscore build metadata encoding. Manifest
digest selectors use direct digest lookup. Explicit ranges use a complete
tag list and inspect the highest matching precedence, or matching
candidates when an archive digest is supplied. Equal-precedence ambiguity
is rejected. Discovery does not download chart layers.

The repository index is bounded to 4 MiB, tag lists to 256 KiB and 10,000
tags, and OCI candidate inspection to 32 manifests. Paginated tag lists
are rejected rather than silently resolving an incomplete catalog.
The same-origin HTTPS policy and explicit Basic or pre-issued Bearer
credentials apply. Acquisition independently rechecks selected pins.
This profile does not certify automatic token exchanges, cross-origin
redirects or commercial registry interoperability.

References: [Helm registries](https://helm.sh/docs/topics/registries/),
[Helm repository index](https://github.com/helm/helm/blob/v4.3.2/pkg/repo/v1/index.go),
and [Helm OCI tag resolution](https://github.com/helm/helm/blob/v4.3.2/pkg/registry/tag.go).
