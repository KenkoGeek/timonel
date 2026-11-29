# Chart acquisition

The internal acquisition adapter admits pinned local archives, packages
checked local directories with certified Helm 4, and pulls pinned
repository or OCI references when network access is explicitly enabled.
Original archive bytes are preserved. OCI admission checks the manifest
digest and the chart layer digest and length.

Archive reading is in memory, with no filesystem extraction. The strict
portable USTAR profile excludes links, special entries, traversal,
case collisions, PAX and GNU extensions. Admission limits are 32 MiB
compressed and per file, 128 MiB expanded TAR data, 256 KiB metadata,
10,000 entries and eight nested archive levels. Local directory staging
shares a budget across packaged children.

Remote credentials are scoped to the requested origin and written to
private temporary configuration files rather than command arguments.
The subprocess receives an isolated environment; workspace cleanup is
required. The caller must control local directory parents against
concurrent replacement.

Remote HTTPS and authenticated OCI integration remain uncertified.
Helm's internal download allocation is not bounded by the post-transfer
archive limit. Origin catalog discovery, signature trust, redirect
behavior, metadata parser equivalence and directory digest reproducibility
still require validation. Do not treat this internal adapter as a
certified remote acquisition security boundary.
