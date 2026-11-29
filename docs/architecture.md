# Timonel 4.0 architecture

Timonel is a greenfield, library-first Helm compiler. The TypeScript 7 package
is private during development. No 3.x implementation or compatibility layer
is retained.

## Compiler boundaries

- Contracts: immutable, typed definitions for chart metadata, values,
  expressions, components, diagnostics and artifacts.
- Compiler: pure, deterministic composition and lowering into native Helm
  artifacts, without cluster access.
- Kubernetes integration: use genuine cdk8s and schema-backed constructs,
  preserving scope and resource identity.
- Helm integration: invoke the supported stable Helm 4 engine for validation
  and lifecycle operations through an isolated subprocess boundary.
- Importer: acquire and verify pinned external charts; do not rewrite their
  templates or treat imported YAML as a native authoring API.
- CLI: a secondary adapter over the library contracts.

TypeScript composition and Helm render-time computation are distinct.
Deferred values and template control structures require a structured,
lexically scoped intermediate representation; no arbitrary template strings,
untyped manifest injection or speculative evaluation of runtime values.

## Safety and verification

Keep compiler operations offline by default. Explicitly authorize live reads
and writes; validate target identity before mutation. Unknown evidence must
not imply approval. Validate paths, archives, subprocess arguments and
untrusted schemas at their boundaries. Diagnostics expose safe public fields;
underlying errors and sensitive values must not enter serialized reports.

Use strict TypeScript, meaningful public JSDoc, cohesive modules and the
512-code-line limit. Evaluate existing upstream libraries before implementing
domain-neutral functionality. Validate declarations, rendered YAML and real
Helm 4 behavior with focused tests; use isolated local kind workloads when
testing installation or lifecycle. See [AGENTS.md](../AGENTS.md).

## Delivery order

Prioritize native chart authoring and compiler functionality. Build only the
foundations necessary for each vertical slice; integrate the importer, CLI,
operational features and full regression certification incrementally.

WorkflowForge will generate GitHub Actions workflows from pinned Python
definitions. CI integration and publication are separate from compiler
functionality and must not delay the initial native chart slice. Development
publication remains disabled.
