# AGENTS.md

This file defines the engineering rules for humans and AI agents contributing to Timonel.

These rules are normative. Changes that conflict with them require an explicit architectural
decision approved by the project owner. Read this file and the local Spec Kit constitution,
specification, plan, tasks and relevant parity entries at the beginning of every task and
after a handoff. The owner-approved 4.0 reset supersedes 3.x compatibility obligations;
do not apply this reset to the existing stable release branch.

## 1. Project intent

Timonel is a TypeScript library for building Helm charts programmatically on top of cdk8s,
cdk8s-plus, constructs, and other typed Kubernetes abstractions.

The primary product is the library API. The CLI is secondary.

The project optimizes for:

- compile-time safety;
- predictable runtime behavior;
- faithful Helm output;
- composability with cdk8s and constructs;
- small, explicit public APIs;
- strong compatibility guarantees for published packages.

Do not optimize for convenience by bypassing TypeScript when a typed abstraction is available.

### 1.1 Timonel 4.0 non-negotiable constraints

- TypeScript 7.0 or later; ESM; strict compiler settings. Verify the actual toolchain and
  downstream declaration compatibility; do not fall back to TypeScript 6.
- Helm 4 only. Helm 3 charts and releases are migration inputs, not a second runtime.
- AGPL-3.0-only is the approved target for 4.0, subject to the planned rights and dependency
  review before relicensing. Existing published versions retain their licenses.
- The library is the product; the nautical CLI is an adapter. Native typed chart authoring
  is independent of importing external charts.
- Full documented Helm 4 chart-authoring semantic parity is the goal, not a curated subset:
  every Go template control structure, Helm/Sprig function, built-in object, helper,
  packaging and lifecycle capability must have a typed representation and evidence.
  Use the atomic parity inventory as an expandable implementation checklist.
- Preserve TypeScript compile-time composition and deferred Helm render-time semantics as
  separate stages. Never convert unknown runtime values into host-language constants.
- No backward compatibility with the Timonel 3.x public API or CLI is required in 4.0.
  Subsequent releases follow SemVer. No legacy aliases, raw YAML or arbitrary template
  authoring escape hatches, unsafe casts, fake typing, or hidden Kubernetes resources.
  Imported upstream chart templates remain opaque pinned dependencies.

### 1.2 Maintainability and file size

Every first-party hand-maintained source code file MUST contain at most 512 lines of code.
Count nonblank physical source lines that contain code, including declarations, braces,
imports and inline comments on lines that also contain code. Exclude comment-only lines,
JSDoc/TSDoc and blank lines. Markdown, prose documentation, data-only files and generated
build artifacts are not source code and are not subject to this limit. Never truncate
documentation or count Markdown fences as source files.

Use cohesive domain modules, focused classes, pure functions and reusable constructs as
appropriate. Split a growing module by responsibility and stable typed interfaces, not by
line ranges, arbitrary part numbers, concatenation, code minification or removing whitespace.
Avoid giant utility modules, duplicate wrappers, circular dependencies, needless inheritance,
deep nesting and speculative abstractions. Prefer composition; classes are appropriate for
state, invariants and lifecycle; functions for stateless transformations; constructs for
reusable resource ownership; discriminated unions and exhaustive checks for compiler IR.
Keep public exports intentional, internal helpers private and dependencies directional.

The planned automated code-line gate will cover tracked TypeScript and JavaScript source (including
tests, scripts, examples and source configuration). Run it on changed/staged files during
development and PRs. The 4.0 implementation is greenfield; no legacy source or size exceptions
are retained. Once implemented, the whole-repository code-line check MUST pass before release.
Other hand-maintained programming languages, if introduced, follow the same limit and
require
an appropriate language-aware check. No inline suppression of the size gate.

## 2. Typed-first architecture

### 2.1 Prefer typed constructs

New Kubernetes resources SHOULD be expressed through, in this order:

1. cdk8s-plus constructs when an appropriate stable construct exists;
2. cdk8s `ApiObject` with a typed Timonel spec when no suitable higher-level construct exists;
3. a focused typed Timonel abstraction for recurring patterns;
4. extend the schema generator or typed compiler IR if none of the above can express the behavior.

There is no raw YAML or arbitrary Go-template escape hatch.

Before creating a Timonel-specific abstraction, check whether cdk8s, cdk8s-plus, constructs, or an
official ecosystem package already provides the capability.

Do not duplicate an existing typed upstream abstraction without a documented reason.

### 2.2 Raw YAML is not a primary API

Do not introduce new public APIs whose normal usage requires callers to pass arbitrary YAML strings.

Raw manifest ingestion and raw synthesized asset injection are not public chart-building APIs.
Standard resources belong on upstream typed constructs; CRDs require schema-backed typed constructs.

Helm helpers must remain structured and typed, not arbitrary manifest strings.
Typed reusable resource composition must preserve validated resource contracts.

Whole-resource and field conditions, loops, helpers, values, pipelines, and dynamically
generated resource families MUST use typed deferred expressions. The implementation and public
contracts are designed from scratch. Data-only strings, such as container arguments and
ConfigMap payloads, remain valid typed values.
Do not interpret arbitrary strings as executable templates. Resolve unrestricted dynamic
template semantics explicitly; never claim equivalent static guarantees for raw tpl.

### 2.3 No fake type safety

A public API described as type-safe MUST provide type safety to downstream consumers through the
generated `.d.ts` files.

Runtime proxies, casts, `unknown`, or `any` do not count as type safety if a consumer cannot compile
the documented API.

For generic APIs such as `valuesRef<T>()`:

- property access MUST reflect the shape of `T`;
- nested properties MUST preserve their nested TypeScript types;
- array element callbacks MUST expose the element type;
- invalid properties MUST fail TypeScript compilation;
- public examples MUST compile against the built package declarations.

## 3. Public API contracts

### 3.1 Types and runtime must agree

Every exported function, class, method, and property MUST behave exactly as its TypeScript
declaration promises.

Examples of forbidden behavior:

- declaring `Promise<T>` but returning `T` at runtime;
- declaring one object type but returning a different marker object;
- exposing options that are silently ignored;
- monkey-patching public methods to change their runtime contract;
- documenting a property or method that does not exist in the generated declarations.

Do not use casts to hide contract mismatches. Fix the contract or the implementation.

### 3.2 Public options must work

Every property in an exported options interface MUST have observable, tested behavior.

If an option is obsolete after the 4.0 reset:

- deprecate it explicitly;
- document the replacement;
- remove it only according to SemVer.

Never leave inert configuration in the public API.

### 3.3 Keep exports intentional

`src/index.ts` is the primary public surface.

Before exporting something new, determine whether consumers truly need it. Prefer exposing stable
concepts instead of internal implementation details.

Subpath exports in `package.json` are also public API and carry the same compatibility obligations.

## 4. cdk8s and constructs integration

Timonel SHOULD compose with existing construct trees rather than force isolated trees when
composition is possible.

When accepting a `Construct` or `Chart` scope:

- actually use it;
- preserve construct IDs and ownership semantics;
- avoid creating hidden `App` instances unless the API explicitly owns the application lifecycle;
- test embedding Timonel in an existing cdk8s application.

Prefer returning the real typed cdk8s/cdk8s-plus resource created by the operation.

Do not create fake Kubernetes resources solely to satisfy a return type.

## 5. Helm generation

Generated Helm must be treated as product output, not an implementation detail.

For every Helm-related feature:

- validate the resulting YAML/template, not only intermediate JavaScript objects;
- ensure whitespace and indentation are stable;
- preserve Helm expressions without accidental quoting or escaping;
- avoid hidden resources or duplicate manifests;
- use deterministic filenames and ordering where practical;
- test nested conditions, loops, `with`, arrays, maps, and empty values.

Follow Helm 4 chart conventions: standard metadata and names, namespaced reusable
helpers, appropriate quoting and whitespace, schema-validated values, chart dependency
semantics, explicit hooks and static CRD lifecycle, scoped RBAC and clear runtime
requirements. Verify output with real Helm 4. Treat native Helm artifacts as the product;
do not introduce a required operator or runtime service. Preserve imported chart
templates and dependency digests. Separate deterministic package generation from
context-dependent rendering.

String post-processing SHOULD be minimized. Prefer structured transformations where feasible.

If string post-processing is unavoidable, it MUST have focused regression tests covering malformed
and nested cases.

## 6. Typed values and deferred expressions

The new typed Helm-values API MUST satisfy both compile-time and runtime tests.

Required properties:

- mapped property access from `T`;
- nested proxy typing;
- correct primitive operations by value type where feasible;
- correct array element typing for `range()`;
- correct scoped typing for `with()`;
- no divergence between marker interfaces and returned runtime objects;
- deterministic serialization through the Helm YAML serializer.

Do not extend the expression API until the base type/runtime contract is correct.

## 7. Error handling

Library code MUST throw useful `Error` objects rather than terminate the process.

Errors SHOULD include:

- the failed operation;
- the resource or identifier where useful;
- the underlying cause using `Error.cause` when available.

Do not expose secrets, tokens, credentials, or full sensitive manifests in error messages or logs.

Avoid `console.*` in library internals. Use a focused diagnostic boundary where appropriate.

## 8. Security

Treat all caller-provided names, paths, YAML, Helm fragments, environment names, and file
destinations as untrusted input.

Requirements:

- prevent path traversal;
- reject control characters where filenames are involved;
- do not construct shell commands from untrusted input;
- escape template literals where a typed abstraction cannot eliminate interpolation;
- do not log credentials or secrets;
- keep dependency audit findings visible.

Security validation must not provide a false sense of safety. A validator should only claim
guarantees it actually enforces.

Web-only findings (e.g. browser XSS) are not applicable without a reachable browser/web sink in
this chart-generation library; assess regex findings by actual reachability and
resource-exhaustion risk, not by generic web scanner classifications.

## 9. Dependency policy

Prefer mature upstream libraries over reimplementing Kubernetes or Helm domain models.

When upgrading dependencies:

- verify their actual Node.js engine ranges;
- keep `package.json#engines` compatible with the complete runtime and development toolchain;
- run focused local compatibility checks and require the full CI matrix on the PR;
- review generated declarations and package contents;
- avoid unnecessary runtime dependencies.

Runtime dependencies belong in `dependencies`; build, lint, test, and release tooling belongs in
`devDependencies` unless consumers need it at runtime.

Do not keep unused dependencies.

## 10. Testing requirements

### 10.1 Feature-first development and focused checks

Implement the functionality first after official research and design. Add specific unit,
consumer-type, rendered Helm or integration tests that exercise the new behavior, failure
paths and confirmed regressions; tests must exist before the PR is ready. TDD is optional,
not a mandatory test-first workflow. Do not substitute test-only work or excessive mocks
for a deliverable capability. During development run only tests affected by the feature
and focused lint, code-line, documentation and type/build checks required for that change.
Illustrative commands for the implementation phase (the code-line command is planned):

```bash
pnpm exec vitest run --config vitest.config.ts tests/path/to/feature.test.ts
pnpm exec vitest run --config vitest.integration.config.ts tests/path/to/feature.integration.test.ts
pnpm exec oxlint --deny-warnings path/to/changed.ts
pnpm check:code-lines --staged
```

Use a focused TypeScript project or build/declaration check when required by the changed
public contract. Do not run the entire unit/integration suite, coverage, full audit or
global formatting in every task or commit. The PR pipeline runs the complete regression,
type, lint, build, consumer declaration, documentation, security and packaging checks
on the supported matrix. Do not duplicate full local runs merely because CI will run them.
Targeted real Helm 4 fixtures are required where rendering changes; complete parity,
lifecycle and scale certification are release gates. Pre-commit checks stay staged-file
focused; commit message validation remains mandatory.

### 10.2 Test public consumer behavior

Tests under Vitest are not sufficient for TypeScript API claims because transpilation can skip
consumer-facing type checking.

For public typed APIs, add compile-time consumer tests that import the package API or generated
declarations and verify:

- documented valid examples compile;
- documented invalid examples fail with `@ts-expect-error` or an equivalent type-test mechanism;
- runtime behavior matches the same API contract.

### 10.3 Test rendered output

Resource helpers MUST test the final synthesized Helm output where rendering behavior is material.

Do not assert only that an object was created if the user consumes generated YAML.

For every chart-affecting task, create or extend a complex native TypeScript chart
fixture and run the focused relevant rendering and regression scenarios after the
functionality is implemented. Cover unconditional scalar references as well as
conditional values and resources, nested ranges and scopes, helpers, pipelines,
quoting, indentation, YAML scalar types, empty/null/false/zero values, multiline
strings, nested maps/lists and interacting chart dependencies as applicable. Check
the final emitted YAML with Helm 4 lint, template and a YAML parser; compare expected
rendered object values and types, not only snapshots. Reject unresolved expressions,
malformed documents and accidental quoting or stringification.

Use disposable kind clusters on a verified Docker or Podman provider for focused
installation scenarios when a change affects installability or lifecycle. Verify
actual resource creation, readiness and the expected behavior, including upgrades
and rollback where relevant; provision required controllers explicitly. Full PR CI
must include complex chart rendering and cluster installation regression coverage.
Do not create a cluster for every isolated unit test or run unrelated full suites
locally. Maintain and progressively extend The Fleet and other complex fixtures
throughout implementation, not only at final certification. See the local complex
chart specification for evidence requirements. Never use a production context.

### 10.4 Performance tests

Do not place strict wall-clock assertions under coverage instrumentation.

Performance benchmarks and correctness tests are separate concerns.

## 11. Documentation

Public examples are executable specifications. Every public class, constructor, method,
function, interface, type alias, enum, relevant property, overload and exported helper
MUST have English JSDoc using compatible TSDoc conventions. Write a useful summary and
document contract semantics, parameters/type parameters, return values, errors, side
effects, constraints and examples where relevant. Use `@param`, `@typeParam`, `@returns`,
`@throws`, `@example` and `@remarks` appropriately; avoid redundant annotations or
comments that only restate names and types. Explain why, not obvious syntax, internally.
Preserve the comments in emitted declarations and verify IDE-consumable API documentation
against the packed package. Generated typed functions and resources require meaningful
source-derived descriptions and signatures, not placeholder documentation. Do not
claim documentation coverage just because a comment exists.

Use official sources as the engineering reference: [TypeScript handbook](https://www.typescriptlang.org/docs/handbook/intro.html),
[TypeScript declaration-file do's and don'ts](https://www.typescriptlang.org/docs/handbook/declaration-files/do-s-and-don-ts.html),
[TSDoc](https://tsdoc.org/), [cdk8s documentation](https://cdk8s.io/docs/latest/),
[Helm best practices](https://helm.sh/docs/chart_best_practices/),
[Helm template guide](https://helm.sh/docs/chart_template_guide/),
[Kubernetes API reference](https://kubernetes.io/docs/reference/kubernetes-api/),
[kind documentation](https://kind.sigs.k8s.io/docs/user/quick-start/) and
[Vitest CLI](https://vitest.dev/guide/cli.html). Verify version-specific behavior against
the pinned upstream source and executable fixtures before implementation.

Every code example showing a supported TypeScript API SHOULD compile against the current public
declarations.

Do not document an API as recommended, type-safe, or production-ready unless its declarations and
runtime support that claim.

When deprecating an API:

- add `@deprecated` in TypeScript/JSDoc;
- document the replacement;
- stop using it in examples;
- include the migration path in release notes when user action is required.

## 12. SemVer and deprecation

Timonel is a published library; public API changes follow SemVer.

- fixes preserving public contracts: patch;
- backward-compatible public capabilities: minor;
- breaking removals or incompatible signature/behavior changes: major.

Deprecation is preferred for subsequent releases when a public API has shipped. The
owner-approved 4.0 reset has no 3.x compatibility or deprecation requirement.

Do not create fake `fix` or `feat` commits solely to force a release version.

## 13. Git and pull requests

Use Conventional Commits with the repository's required scope rules.

Examples:

```text
fix(values-ref): align proxy runtime with public types
feat(resources): add typed HPA helper
refactor(rutter): remove synchronous method monkey-patching
docs(agents): define typed-first contribution rules
```

Keep pull requests focused. Do not mix unrelated dependency upgrades, architecture changes, bug
fixes, and release-system changes in the same PR unless they are inseparable.

Do not push directly to protected `main` for normal development. Use a short-lived branch and a PR.

## 14. CI/CD

CI validates code. Publishing is a separate responsibility.

The intended release model is trunk-based:

- `main` is the permanent source branch;
- ordinary stable maintenance pull requests target `main`;
- 4.0 implementation uses focused branches and PRs targeting `next` once established;
- `next` PRs require full CI; no publication or branch protection bypass;
- successful `main` builds may publish canary packages;
- stable npm publication requires an explicit release action and production approval;
- package publishing should use npm Trusted Publishing/OIDC rather than long-lived npm tokens.

GitHub Actions MUST be pinned to immutable full commit SHAs.
Use WorkflowForge for all new or regenerated GitHub Actions workflows, with pinned
compiler dependencies and tracked Python sources under pipelines/. Do not edit generated
workflow YAML manually. Prioritize compiler functionality; integrate full CI after
functional slices are available, without weakening required PR/release checks.

CI jobs SHOULD run with the minimum permissions required.

## 15. Agent workflow

### 15.1 Planning boundary

During constitution, specify, plan, tasks and analyze, restrict changes to planning
documents and explicitly requested engineering instructions. Research official upstream
documentation and inspect existing source when necessary. Do not implement features,
modify CI, hooks, package manifests or lint/build configuration, install dependencies,
run project scripts, builds, tests or regressions, deploy, commit or push. Record these
as pending implementation tasks. Proceed to implement only after explicit owner
authorization. Spec Kit remains local and untracked.

### 15.2 Implementation workflow

Every individual implementation task, not merely every phase or PR, MUST complete
the following sequence: official upstream research (Kubernetes, Helm 4, TypeScript,
cdk8s, Go templates, Sprig and other relevant primary documentation); analysis of
the existing implementation and design; implementation; focused feature tests and
complex chart validation where applicable; a separate senior review of the actual
diff and evidence; resolve findings; update documentation and Spec Kit evidence;
mark the task [x] in the local Spec Kit tasks.md only when all applicable acceptance
checks and senior review pass, then create its own focused Conventional Commit.
Record the source links, analysis, changed files, relevant test results, review
findings and commit SHA for each task. If the commit fails, reopen the task and
resolve the failure; never claim completion on failed or skipped mandatory checks.
Keep Spec Kit evidence untracked. Continue immediately with the next eligible task
in dependency order without waiting for renewed approval for each authorized
implementation task. Blocked tasks remain [ ] with a concrete reason. PR CI
runs full regression before merge. A planning or research-only task is not permission
to implement, execute tests or commit before the owner authorizes implementation.

When an AI agent works on Timonel, it MUST:

1. read this file and load the local Spec Kit context before modifying the repository;
   use the constitution -> specify -> plan -> tasks -> analyze -> implement workflow;
   keep .specify/, specs/ and .speckit-agent/ excluded from Git, lint/format sweeps and
   published artifacts; never stage or push them;
   follow the current task and its acceptance evidence rather than inventing new scope;
2. research current official upstream sources, inspect implementation and tests, then design;
3. reproduce bugs where practical instead of guessing;
4. prefer upstream typed constructs over handwritten YAML or duplicate models;
5. implement the feature, then add focused tests and regression cases;
6. validate generated `.d.ts` for public API changes;
7. run focused checks and perform senior review, resolve findings, update English docs
   and local parity/task evidence, then create a focused conventional commit/PR;
   require full PR CI before merge; report unverified or failing gates explicitly;
8. distinguish pre-existing failures from regressions introduced by the change;
9. avoid unrelated cleanup in focused tasks;
10. report any required external configuration that cannot be changed from repository code.

An agent MUST NOT:

- silence a failing test without understanding the cause;
- weaken type safety to make compilation pass;
- add `any` as a shortcut around an API design problem;
- change a public contract silently;
- fabricate compatibility with versions not tested or supported;
- introduce hidden Kubernetes resources;
- bypass branch protections or release approvals for convenience.

## 16. Definition of done

A library change is done only when all applicable statements are true:

- the public API is intentional;
- TypeScript declarations match runtime behavior;
- consumer-facing examples compile;
- final Helm output is correct; chart-affecting changes have focused complex chart
  rendering evidence, and install/lifecycle changes have disposable-cluster evidence;
- no hidden resources are generated;
- tests cover the regression or capability;
- changed-file checks and relevant type/build/consumer checks pass locally; full CI
  regression and security gates pass on the PR before merge;
- every changed source file satisfies the 512 code-line limit and public API docs are useful;
- security implications were considered;
- each implementation task records research, analysis, focused validation, senior review
  and its own commit;
- documentation reflects the real API;
- SemVer impact is understood;
- required CI/release configuration is documented.
