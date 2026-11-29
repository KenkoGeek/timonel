# Chart acquisition

The internal acquisition adapter admits pinned local archives, packages
checked local directories with certified Helm 4, and retrieves pinned
repository or OCI references when network access is explicitly enabled.
Original archive bytes are preserved. All acquired archives are checked
with the certified Helm reader offline after admission.

Remote acquisition uses bounded HTTPS GET requests rather than Helm's
unbounded network download path. TLS certificate and hostname checks
remain enabled, with TLS 1.2 or later. A caller may supply an explicit
private CA bundle. Basic credentials or a pre-issued bearer token are
scoped to the exact authorized HTTPS origin, including port. Credentials
are held in memory, never passed to Helm or stored in its configuration.
No redirects, embedded credentials, query strings, proxy helpers,
automatic token exchanges or response decompression are permitted.

Each request has a maximum 30-second absolute deadline, optionally
shortened, and a 16 KiB response header limit. Repository indexes are
limited to 4 MiB, OCI manifests and configuration to 256 KiB each,
and chart bodies to 32 MiB. Declared and actual body lengths are checked
during transfer. A geometrically growing bounded buffer avoids retaining
a separate allocation for each response chunk. Interrupted, upgraded
and non-successful responses
are rejected without exposing their bodies in diagnostics.

Repository acquisition checks the live origin index for the exact
selected chart name, version and archive digest. The first chart URL
must remain on the same HTTPS origin. OCI acquisition retrieves the
pinned manifest, verifies its digest and the config and chart descriptors,
and checks the config's exact name and version. The chart archive digest,
size and metadata must match the selected evidence. No version fallback
is performed. A supplied manifest must match the live manifest.

Archive reading is in memory without filesystem extraction. The strict
portable USTAR profile excludes links, special entries, traversal,
case collisions, PAX and GNU extensions. Admission limits are 32 MiB
compressed and per file, 128 MiB expanded TAR data, 256 KiB metadata,
10,000 entries and eight nested archive levels. Local directory staging
shares a budget across packaged children. Caller-controlled local
directory parents are required to avoid concurrent path replacement.

The transport is not a network sandbox: the caller must authorize the
origin and enforce deployment-specific network and concurrency policy.
TLS and digest agreement establish origin and content integrity, not
publisher signature trust. Automatic registry authentication challenges,
cross-origin blob redirects, commercial registry interoperability and reproducible
directory archive generation
remain outside this certified slice. See [chart sources](chart-sources.md)
for bounded remote catalog discovery. Replay the acquired archive bytes
rather than repackaging a directory. Test fixtures use real loopback TLS
and OCI Distribution-compatible endpoints, not a commercial registry.

References: [Node HTTPS](https://nodejs.org/api/https.html),
[OCI Distribution 1.1.1](https://github.com/opencontainers/distribution-spec/blob/v1.1.1/spec.md),
and [Helm registries](https://helm.sh/docs/topics/registries/).

## Security regression certification

The archive tests exercise the exact shared expanded-byte and entry
budget across sibling dependencies, including the first byte or entry
beyond the limit. Case aliases across implicit directories, duplicate
directories and links inside packaged descendants are rejected.

The public import integration tests verify that traversal, intermediate
directory symlinks, version and digest mismatches, linked archive
entries and oversized expansion cannot publish cache objects. A
sentinel outside the project and the original archive bytes remain
unchanged. An authenticated loopback HTTPS repository serves both a
correctly pinned unsafe archive and a substituted response body. Both
are rejected; an admitted archive is accepted afterward. A matching
digest establishes byte integrity, not archive safety.
