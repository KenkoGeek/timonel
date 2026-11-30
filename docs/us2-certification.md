# US2 compiler certification

This acceptance exercise compares the native-only and mixed compilation
paths using independent project roots and fresh offline CLI processes.
Both use the same explicit capability profile and pinned toolchain.
The mixed variant replays a verified cached OCI dependency.

Run the focused certification from the repository root:

```sh
pnpm run build
pnpm run typecheck:consumer
export TIMONEL_TEST_HELM=/absolute/path/to/helm
node --test tests/unit/{graph,dependency-graph,ports,voyage}.test.ts
node --test tests/integration/compiler.test.ts
```

Use the certified Helm 4.3.2 executable, Node 26.12.1 and TypeScript 7.0.2
for this evidence. The test compares every registered file byte and
directory path across two independently published artifacts per variant.
It also checks the original OCI archive and manifest, successful real
Helm inspection, matching render samples and unchanged artifact bytes.

The guarantee applies to the compiler's registered artifact tree, not
to compressed parent packages produced by Helm or arbitrary third-party
rendering. Helm lifecycle installation and comprehensive version-matrix
certification are separate gates.

## Acceptance evidence

The graph and binding tests cover required inputs, duplicate identities,
cycles, incompatible contracts, secret downgrades and invalid consumers.
The compiler fixture checks both native-only and mixed artifacts, registry
reuse, strict lint and two render samples per simulated release mode.
A synthetic inline Secret is rejected with exit code 3 and redacted
findings. The reports identify the expected policy rule and artifact,
and the registered files remain unchanged.

A local deny-all HTTP endpoint observes the supplied synthetic Kubernetes
context. GET and POST positive controls prove the recorder works before
the counters are reset. Offline rig and inspect make zero requests to
that endpoint. The subprocess environment is isolated from real cluster
credentials. This is scoped observation of the supplied context, not
a system-wide network trace or a sandbox for arbitrary author code.

The consolidated local US2 regression passed 102 unit and 13 integration
tests with no failures or skips, using Helm 4.3.2 and strict TypeScript
7.0.2. A separate personal senior review strengthened report assertions
for artifact identity, resource counts, policy decisions and render
samples. No external reviewer was used.

Graph validation does not resolve port payloads into resource fields.
General Helm parity, cluster lifecycle and the full PR CI matrix remain
separate acceptance gates.
