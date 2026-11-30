# Native lifecycle and static CRDs

Register an existing admitted cdk8s resource with registerHook, specifying
a nonempty set of Helm 4 events, an optional signed 32-bit weight, and
delete and output log policies. The compiler owns the four hook
annotations. It does not execute hooks or mutate the original resource.
The default deletion policy is before-hook-creation; explicit policies
replace that default. Helm orders hooks by weight and name. Hook
resources are not ordinary release-managed resources. Output log
policies copy logs to the Helm client, not a persistent log store.

registerHelmTest fixes the event to test and admits Job and Pod resources.
The generated cdk8s classes are structurally compatible in TypeScript;
actual resource kind and typed origin are checked during admission.
Legacy test-success and crd-install aliases are excluded.

StaticCrd provides a restricted structural schema profile for
apiextensions.k8s.io/v1 CRDs, with multiple versions, one served storage
version, explicit names/scope, None conversion and optional status.
Pass branded declarations through packaging.crds. Canonical JSON
documents (valid YAML) are emitted under crds/ without Go evaluation.
Duplicate native CRD identities are rejected across physical chart
placements. Opaque imported definitions are preserved, not reconciled
against native CRD identities. Generic untyped CRD resource admission
remains blocked. The restricted schema is not a complete Kubernetes
structural schema validator. Defaults, scale, printer columns, CEL,
webhook conversion and constructor generation remain future scope.

Helm client-side template/lint/package tests verify rendered annotations,
test exclusion, CRD inclusion and exact packaged bytes. They do not
execute hooks or establish CRDs. Actual lifecycle behavior is certified separately in an isolated
cluster. The broader reusable infrastructure and full installation
regression in PR CI remain part of T113.
Helm does not generally upgrade or delete static CRDs on release
upgrade/uninstall; never use shared CRDs for destructive lifecycle tests.

## Local runtime certification

The reusable test-only runner creates a fresh randomly named Kind cluster
for each selected repository E2E scenario. It checks pinned tool hashes,
a local Docker Unix endpoint, ownership of the control-plane container,
the published loopback API endpoint and a private single-context kubeconfig.
Workloads use a locally loaded, architecture-pinned BusyBox image and
do not mount service account credentials. Helm plugins and kubectl
preferences are disabled. The test process receives a minimal environment.
This is a trusted test harness, not a sandbox for untrusted test code.

### Reproducing the scenario

After building the project, acquire the pinned test tools and images:

```bash
export TIMONEL_TEST_TOOL_DIR="$PWD/.tmp/kind-0.33.0"
export TIMONEL_TEST_DOCKER_CONTEXT=desktop-linux
bash tests/e2e/prepare-kind.sh
export TIMONEL_TEST_KIND="$TIMONEL_TEST_TOOL_DIR/kind"
export TIMONEL_TEST_KUBECTL="$TIMONEL_TEST_TOOL_DIR/kubectl"
export TIMONEL_TEST_HELM="$PWD/.tmp/helm-4.3.2/darwin-arm64/helm"
bash tests/e2e/run-kind.sh tests/e2e/helm-lifecycle.test.ts
```

The dedicated compatibility entry point, tests/e2e/run-kind-lifecycle.sh,
runs the same lifecycle scenario. With no arguments, run-kind.sh
discovers all top-level E2E test files and creates a separate cluster
for each. Explicit local Docker context and absolute tool paths are
required. No existing cluster or kubeconfig is accepted. Cleanup is
verified on normal exit and attempted on INT/TERM; forced termination
or provider failure can require manual cleanup of the named disposable
cluster. The runner never deletes unrelated clusters.

Helm 4.3.2, Kind 0.33.0, kubectl 1.37.0 and Kubernetes 1.37.0 are
pinned. Darwin ARM64 is locally certified; Linux AMD64 is configured
for the GitHub-hosted CI runner, not locally certified. The lifecycle
scenario covers install, upgrade, rollback, twice-run Helm tests,
failed-upgrade recovery, uninstall, CRD admission, pruning and status.
It confirms that the CRD and custom instance survive release removal.
The full Fleet installation scenario is added by subsequent tasks.
