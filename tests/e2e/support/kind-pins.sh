# Source only from trusted test runners. Official release asset/image digests.
KUBE_VERSION="${TIMONEL_TEST_KUBE_VERSION:-v1.37.0}"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    TOOL_OS=darwin
    TOOL_ARCH=arm64
    BUSYBOX_SHA=d82c2ab94640ded77cf76514ce6a84870761105058a4a9e51b05a8a79be97a6c
    ;;
  Linux-x86_64)
    TOOL_OS=linux
    TOOL_ARCH=amd64
    BUSYBOX_SHA=66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4
    ;;
  *) echo 'Unsupported Kind test platform' >&2; exit 2;;
esac
# Only official Kind release pairs; 1.36.1 is a patch proxy, not 1.36.0.
case "$KUBE_VERSION" in
  v1.34.0)
    KIND_VERSION=v0.30.0
    NODE_IMAGE='kindest/node:v1.34.0@sha256:7416a61b42b1662ca6ca89f02028ac133a309a2a30ba309614e8ec94d976dc5a'
    if [ "$TOOL_OS" = darwin ]; then
      KIND_SHA=ceaf40df1d1551c481fb50e3deb5c3deecad5fd599df5469626b70ddf52a1518
      KUBECTL_SHA=d491f4c47c34856188d38e87a27866bd94a66a57b8db3093a82ae43baf3bb20d
    else
      KIND_SHA=517ab7fc89ddeed5fa65abf71530d90648d9638ef0c4cde22c2c11f8097b8889
      KUBECTL_SHA=cfda68cba5848bc3b6c6135ae2f20ba2c78de20059f68789c090166d6abc3e2c
    fi
    ;;
  v1.35.0)
    KIND_VERSION=v0.31.0
    NODE_IMAGE='kindest/node:v1.35.0@sha256:452d707d4862f52530247495d180205e029056831160e22870e37e3f6c1ac31f'
    if [ "$TOOL_OS" = darwin ]; then
      KIND_SHA=88bf554fe9da6311c9f8c2d082613c002911a476f6b5090e9420b35d84e70c5c
      KUBECTL_SHA=cf699c56340dc775230fde4ef84237d27563ea6ef52164c7d078072b586c3918
    else
      KIND_SHA=eb244cbafcc157dff60cf68693c14c9a75c4e6e6fedaf9cd71c58117cb93e3fa
      KUBECTL_SHA=a2e984a18a0c063279d692533031c1eff93a262afcc0afdc517375432d060989
    fi
    ;;
  v1.36.1)
    KIND_VERSION=v0.32.0
    NODE_IMAGE='kindest/node:v1.36.1@sha256:3489c7674813ba5d8b1a9977baea8a6e553784dab7b84759d1014dbd78f7ebd5'
    if [ "$TOOL_OS" = darwin ]; then
      KIND_SHA=dca67911095a110c2b5c36e26df6cac860c602033e456c0db47be498cdef1ebb
      KUBECTL_SHA=9092778abaef3079449da4cd70ded0e4be112480c93efcdeace3155968d1d133
    else
      KIND_SHA=50030de23cf40a18505f20426f6a8506bedf13c6e509244bd1fa9463721b0f54
      KUBECTL_SHA=629d3f410e09bf49b64ae7079f7f0bda1191efed311f7d37fdbab0ad5b0ec2b7
    fi
    ;;
  v1.37.0)
    KIND_VERSION=v0.33.0
    NODE_IMAGE='kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5'
    if [ "$TOOL_OS" = darwin ]; then
      KIND_SHA=0c8c7dbe5e23594a198b786c4bc13dacc101fa6196b0cb0b23a1ca44e61f4b4f
      KUBECTL_SHA=583beedaebe422e71d3f1a96acef8b1fef86ea2f09a45ad01aa6c9ce287c1380
    else
      KIND_SHA=aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d
      KUBECTL_SHA=6129359f4e1f3848a5572ccb0b26cf28b8ca08cef38c95a765b2f64a2c961a2f
    fi
    ;;
  *) echo 'Unsupported Kubernetes test version' >&2; exit 2;;
esac

BUSYBOX_IMAGE="docker.io/library/busybox@sha256:$BUSYBOX_SHA"

verify_tool() {
  local file=$1 expected=$2
  case "$file" in /*) ;; *) echo 'Absolute tool path required' >&2; return 2;; esac
  test -f "$file" && test ! -L "$file" &&
    printf '%s  %s\n' "$expected" "$file" | shasum -a 256 -c -
}
