#!/usr/bin/env bash
# Backward-compatible entry point for the focused lifecycle scenario.
set -euo pipefail
exec bash "$(dirname "$0")/run-kind.sh" tests/e2e/helm-lifecycle.test.ts
