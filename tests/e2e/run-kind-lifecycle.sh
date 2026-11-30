#!/usr/bin/env bash
# Test-only runner. Never accepts an existing cluster or kubeconfig.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
: "${TIMONEL_TEST_KIND:?absolute path to verified Kind 0.33.0 required}"
: "${TIMONEL_TEST_HELM:?absolute path to certified Helm required}"
: "${TIMONEL_TEST_DOCKER_CONTEXT:?explicit local Docker context required}"
case "$TIMONEL_TEST_KIND:$TIMONEL_TEST_HELM" in /*:/*) ;; *) exit 2;; esac
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    printf '%s  %s\n' 0c8c7dbe5e23594a198b786c4bc13dacc101fa6196b0cb0b23a1ca44e61f4b4f "$TIMONEL_TEST_KIND" | shasum -a 256 -c -
    ;;
  *) echo 'Local runner currently certifies Darwin ARM64 only'; exit 2;;
esac
export DOCKER_CONTEXT="$TIMONEL_TEST_DOCKER_CONTEXT"
export KIND_EXPERIMENTAL_PROVIDER=docker
unset DOCKER_HOST KUBECONFIG
node_image='kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5'
busybox='docker.io/library/busybox@sha256:d82c2ab94640ded77cf76514ce6a84870761105058a4a9e51b05a8a79be97a6c'
# Only a local Unix socket is allowed. No remote Docker daemon.
endpoint=$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
case "$endpoint" in unix:///*) ;; *) echo 'Non-local Docker endpoint rejected'; exit 2;; esac
docker image inspect "$node_image" --format '{{.Os}}/{{.Architecture}}'
docker image inspect "$busybox" --format '{{.Os}}/{{.Architecture}} {{.Id}}'
base=$(mktemp -d)
name="timonel-t084-$(openssl rand -hex 6)"
tag="timonel-fixture/busybox:$name"
export KUBECONFIG="$base/kubeconfig"
export TIMONEL_TEST_RUN_DIR="$base" TIMONEL_TEST_CLUSTER="$name" TIMONEL_TEST_WORKLOAD_IMAGE="$tag"
if "$TIMONEL_TEST_KIND" get clusters | grep -Fxq "$name"; then rm -rf "$base"; exit 2; fi
if docker image inspect "$tag" >/dev/null 2>&1; then rm -rf "$base"; exit 2; fi
cleanup() {
  result=$?
  trap - EXIT
  set +e
  "$TIMONEL_TEST_KIND" delete cluster --name "$name"; deleted=$?
  "$TIMONEL_TEST_KIND" get clusters > "$base/remaining"; listed=$?
  docker image rm "$tag" >/dev/null 2>&1
  if [ "$deleted" -ne 0 ] || [ "$listed" -ne 0 ] || grep -Fxq "$name" "$base/remaining"; then
    echo "Cleanup failed for owned cluster $name"; result=1
  else
    echo "Disposable cluster cleanup verified: $name"
  fi
  rm -rf "$base"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Verify Helm integrity before creating the cluster.
node --input-type=module -e 'import {HelmEngine} from "./dist/integrations/helm/engine.js"; await HelmEngine.verify(process.env.TIMONEL_TEST_HELM)'
"$TIMONEL_TEST_KIND" version
"$TIMONEL_TEST_KIND" create cluster --name "$name" --image "$node_image" --kubeconfig "$KUBECONFIG" --wait 120s
test "$(kubectl --kubeconfig "$KUBECONFIG" config get-contexts -o name)" = "kind-$name"
kubectl --kubeconfig "$KUBECONFIG" --context "kind-$name" wait --for=condition=Ready nodes --all --timeout=90s
kubectl --kubeconfig "$KUBECONFIG" --context "kind-$name" --request-timeout=15s get --raw /readyz
echo
docker tag "$busybox" "$tag"
# Docker's local image store may retain a multi-platform index with missing
# manifests. Export only the verified platform, then import that archive.
docker image save --platform linux/arm64 --output "$base/workload.tar" "$tag"
"$TIMONEL_TEST_KIND" load image-archive "$base/workload.tar" --name "$name"
node --test tests/e2e/helm-lifecycle.test.ts
