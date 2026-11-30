#!/usr/bin/env bash
# Explicit test-tool acquisition; never modifies global binaries or kubeconfig.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
source tests/e2e/support/kind-pins.sh
: "${TIMONEL_TEST_TOOL_DIR:?absolute test-tool directory required}"
: "${TIMONEL_TEST_DOCKER_CONTEXT:?explicit local Docker context required}"
case "$TIMONEL_TEST_TOOL_DIR" in /*) ;; *) exit 2;; esac
mkdir -p "$TIMONEL_TEST_TOOL_DIR"
export DOCKER_CONTEXT="$TIMONEL_TEST_DOCKER_CONTEXT"
unset DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH KUBECONFIG
endpoint=$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
case "$endpoint" in unix:///*) ;; *) echo 'Non-local Docker endpoint rejected'; exit 2;; esac
download() {
  local name=$1 url=$2 digest=$3 target="$TIMONEL_TEST_TOOL_DIR/$1"
  if [ -e "$target" ] || [ -L "$target" ]; then
    verify_tool "$target" "$digest"
    test -x "$target"
    return
  fi
  local temporary
  temporary=$(mktemp "$TIMONEL_TEST_TOOL_DIR/download.XXXXXX")
  if curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --max-time 120 "$url" -o "$temporary" &&
      verify_tool "$temporary" "$digest"; then
    chmod 700 "$temporary"
    mv -n "$temporary" "$target"
    rm -f "$temporary"
    verify_tool "$target" "$digest"
  else
    rm -f "$temporary"
    return 1
  fi
}
download kind "https://github.com/kubernetes-sigs/kind/releases/download/$KIND_VERSION/kind-$TOOL_OS-$TOOL_ARCH" "$KIND_SHA"
download kubectl "https://dl.k8s.io/release/$KUBE_VERSION/bin/$TOOL_OS/$TOOL_ARCH/kubectl" "$KUBECTL_SHA"
docker pull --platform "linux/$TOOL_ARCH" "$NODE_IMAGE"
docker pull --platform "linux/$TOOL_ARCH" "$BUSYBOX_IMAGE"
