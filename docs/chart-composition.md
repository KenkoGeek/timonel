# Native chart composition

The internal composition stage assembles native chart metadata, defaults and
already-lowered template files into an immutable, path-sorted file list.
Each distinct native definition is lowered once per composition. Its templates
are copied into each physical chart location. Repeated dependency aliases
within a parent share a single vendored child directory, leaving Helm to apply
its normal alias and value-coalescing behavior.

The lowering stage may produce files only under the chart's templates directory.
Paths must use portable lowercase ASCII segments, and library template basenames
must start with an underscore. Duplicate paths, file-directory collisions,
traversal, metadata replacement, sparse arrays, proxies and accessors are
rejected. File contents are preserved as strings and are not evaluated by
the composition stage.

This is an internal boundary for trusted compiler emitters, not a public
raw-template API. It does not discover or resolve imported charts, verify
archives, synthesize cdk8s resources, validate global helper collisions,
resolve port payloads or publish files. Those capabilities require their
respective compiler and importer stages. The current integration fixture
uses independent test-only observation templates to verify placement and
Helm dependency semantics; it does not certify native resource synthesis.

See [Helm charts](https://helm.sh/docs/topics/charts/) and
[the Helm 4.3.2 template engine](https://github.com/helm/helm/blob/v4.3.2/pkg/engine/engine.go).

## External chart source boundary

The [chart source contract](chart-sources.md) now resolves origin-scoped
catalog evidence into exact version and digest pins. The native assembly
stage still does not accept external archives. Verified acquisition,
archive safety, metadata validation and dependency closure must be
completed before opaque upstream chart bytes can be incorporated.
