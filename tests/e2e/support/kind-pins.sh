# Source only from trusted test runners. Official release asset/image digests.
KIND_VERSION=v0.33.0
KUBE_VERSION=v1.37.0
NODE_IMAGE='kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5'
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    TOOL_OS=darwin
    TOOL_ARCH=arm64
    KIND_SHA=0c8c7dbe5e23594a198b786c4bc13dacc101fa6196b0cb0b23a1ca44e61f4b4f
    KUBECTL_SHA=583beedaebe422e71d3f1a96acef8b1fef86ea2f09a45ad01aa6c9ce287c1380
    BUSYBOX_SHA=d82c2ab94640ded77cf76514ce6a84870761105058a4a9e51b05a8a79be97a6c
    ;;
  Linux-x86_64)
    TOOL_OS=linux
    TOOL_ARCH=amd64
    KIND_SHA=aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d
    KUBECTL_SHA=6129359f4e1f3848a5572ccb0b26cf28b8ca08cef38c95a765b2f64a2c961a2f
    BUSYBOX_SHA=66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4
    ;;
  *) echo 'Unsupported Kind test platform' >&2; exit 2;;
esac
BUSYBOX_IMAGE="docker.io/library/busybox@sha256:$BUSYBOX_SHA"

verify_tool() {
  local file=$1 expected=$2
  case "$file" in /*) ;; *) echo 'Absolute tool path required' >&2; return 2;; esac
  test -f "$file" && test ! -L "$file" &&
    printf '%s  %s\n' "$expected" "$file" | shasum -a 256 -c -
}
