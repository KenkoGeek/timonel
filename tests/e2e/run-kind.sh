#!/usr/bin/env bash
# Run each selected repository-owned E2E scenario on a fresh local Kind cluster.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
root="$PWD"
source tests/e2e/support/kind-pins.sh
: "${TIMONEL_TEST_KIND:?absolute path to pinned Kind required}"
: "${TIMONEL_TEST_KUBECTL:?absolute path to pinned kubectl required}"
: "${TIMONEL_TEST_HELM:?absolute path to certified Helm required}"
: "${TIMONEL_TEST_DOCKER_CONTEXT:?explicit local Docker context required}"
case "$TIMONEL_TEST_HELM" in /*) ;; *) exit 2;; esac
verify_tool "$TIMONEL_TEST_KIND" "$KIND_SHA"
verify_tool "$TIMONEL_TEST_KUBECTL" "$KUBECTL_SHA"
export DOCKER_CONTEXT="$TIMONEL_TEST_DOCKER_CONTEXT" KIND_EXPERIMENTAL_PROVIDER=docker
unset DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH KUBECONFIG
endpoint=$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
case "$endpoint" in unix:///*) ;; *) echo 'Non-local Docker endpoint rejected'; exit 2;; esac
test "$(docker image inspect "$NODE_IMAGE" --format '{{.Os}}/{{.Architecture}}')" = "linux/$TOOL_ARCH"
test "$(docker image inspect "$BUSYBOX_IMAGE" --format '{{.Os}}/{{.Architecture}}')" = "linux/$TOOL_ARCH"
# Verify the certified Helm binary before creating any cluster.
node --input-type=module -e 'import {HelmEngine} from "./dist/integrations/helm/engine.js"; await HelmEngine.verify(process.env.TIMONEL_TEST_HELM)'
"$TIMONEL_TEST_KIND" version
"$TIMONEL_TEST_KUBECTL" version --client

if [ "$#" -eq 0 ]; then
  set -- tests/e2e/*.test.ts
fi
# Validate all paths before creating resources. Tests are trusted repository code.
for scenario in "$@"; do
  case "$scenario" in
    tests/e2e/*) filename=${scenario#tests/e2e/};;
    *) echo 'Expected a repository E2E test path' >&2; exit 2;;
  esac
  if ! [[ "$filename" =~ ^[a-z0-9][a-z0-9-]*\.test\.ts$ ]] ||
      [ ! -f "$scenario" ] || [ -L "$scenario" ]; then
    echo "Invalid E2E scenario: $scenario" >&2; exit 2
  fi
done

run_scenario() (
  set -euo pipefail
  base=$(mktemp -d)
  name="timonel-e2e-$(openssl rand -hex 6)"
  tag="timonel-fixture/busybox:$name"
  config="$base/kubeconfig"
  existing=$("$TIMONEL_TEST_KIND" get clusters) || { rm -rf "$base"; exit 2; }
  if grep -Fxq "$name" <<< "$existing" || docker image inspect "$tag" >/dev/null 2>&1; then
    rm -rf "$base"; exit 2
  fi
  export KUBECONFIG="$config"
  cleanup() {
    result=$?
    trap - EXIT
    set +e
    "$TIMONEL_TEST_KIND" delete cluster --name "$name"; deleted=$?
    remaining=$("$TIMONEL_TEST_KIND" get clusters); listed=$?
    if docker image inspect "$tag" >/dev/null 2>&1; then
      docker image rm "$tag" >/dev/null; removed=$?
    else
      removed=0
    fi
    if [ "$deleted" -ne 0 ] || [ "$listed" -ne 0 ] || [ "$removed" -ne 0 ] ||
        grep -Fxq "$name" <<< "$remaining"; then
      echo "Cleanup failed for owned cluster $name" >&2; result=1
    else
      echo "Disposable cluster cleanup verified: $name"
    fi
    rm -rf "$base"
    exit "$result"
  }
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  echo "Scenario: $1"
  "$TIMONEL_TEST_KIND" create cluster --name "$name" --image "$NODE_IMAGE" --kubeconfig "$config" --wait 120s
  test "$("$TIMONEL_TEST_KIND" get nodes --name "$name")" = "$name-control-plane"
  test "$(docker inspect "$name-control-plane" --format '{{index .Config.Labels "io.x-k8s.kind.cluster"}}')" = "$name"
  endpoint=$(docker port "$name-control-plane" 6443/tcp)
  # Require a loopback API endpoint from the exact owned container.
  if ! [[ "$endpoint" =~ ^127\.0\.0\.1:[0-9]+$ ]]; then
    echo 'Unexpected Kind API endpoint' >&2; exit 2
  fi
  chmod 600 "$config"
  docker tag "$BUSYBOX_IMAGE" "$tag"
  docker image save --platform "linux/$TOOL_ARCH" --output "$base/workload.tar" "$tag"
  "$TIMONEL_TEST_KIND" load image-archive "$base/workload.tar" --name "$name"
  # Do not pass ambient cloud credentials or Kubernetes/Helm overrides to tests.
  env -i PATH="$PATH" HOME="$base" TMPDIR="$base" KUBECONFIG="$config" \
    TIMONEL_TEST_HELM="$TIMONEL_TEST_HELM" TIMONEL_TEST_KUBECTL="$TIMONEL_TEST_KUBECTL" \
    TIMONEL_TEST_RUN_DIR="$base" TIMONEL_TEST_CLUSTER="$name" \
    TIMONEL_TEST_KUBE_VERSION="$KUBE_VERSION" \
    TIMONEL_TEST_API_SERVER="https://$endpoint" TIMONEL_TEST_WORKLOAD_IMAGE="$tag" \
    node --test "$root/$1"
)
for scenario in "$@"; do
  run_scenario "$scenario"
done
