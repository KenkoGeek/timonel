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

The explicit test-only runner at tests/e2e/run-kind-lifecycle.sh uses a
fresh random-named Kind cluster, an isolated kubeconfig and pinned Helm,
Kind and Kubernetes images. The local certified platform is Darwin
ARM64 with Docker. Supply absolute TIMONEL_TEST_KIND and
TIMONEL_TEST_HELM paths and TIMONEL_TEST_DOCKER_CONTEXT. Build the
project first. Preload the runner's pinned node and ARM64 BusyBox
images; the workload image is imported locally and uses Never pull
policy. The runner deletes its own cluster on exit.

The runtime fixture verifies install, upgrade, rollback, test and delete
hooks, weight order, successful/failed deletion policies and log output,
CRD discovery, instance admission, pruning, status and served versions.
The dedicated local scenario is not the full T113 reusable PR CI gate.

### Reproducing the certified scenario

After building the project and verifying the pinned tools and images,
run the dedicated test explicitly:

```bash
export TIMONEL_TEST_KIND="$PWD/.tmp/kind-0.33.0/kind"
export TIMONEL_TEST_HELM="$PWD/.tmp/helm-4.3.2/darwin-arm64/helm"
export TIMONEL_TEST_DOCKER_CONTEXT=desktop-linux
bash tests/e2e/run-kind-lifecycle.sh
```

The local scenario passed with Helm 4.3.2, Kind 0.33.0 and Kubernetes
1.37.0 on Darwin ARM64 with Docker. The test loaded the pinned ARM64
BusyBox manifest using a single-platform archive, without external
workload image pulls. Install, upgrade, rollback, two Helm test runs,
failed-upgrade recovery, uninstall, CRD admission, pruning and status
passed; the CRD and custom instance survived release removal. The
disposable cluster was then deleted and its absence verified. This is
a scoped runtime result, not certification of every Kubernetes version,
CRD feature or lifecycle failure mode.
