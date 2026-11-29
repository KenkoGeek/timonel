# Certified Helm engine

Timonel's internal execution boundary admits only the pinned stable Helm
4.3.2 release, source revision
`8346aaa55e7161f7c547212d0a87f01367976727`. There is no Helm 3 fallback.

The initial platform allowlist contains Darwin ARM64 and Linux AMD64.
The gate verifies the executable SHA-256 against the binary extracted
from the official checksum-verified release archive before execution.
It also checks the version, revision, clean build state and mandatory
CLI flag declarations in a temporary environment with plugins disabled.
Every subsequent operation rechecks the executable digest.

Use an absolute path to the extracted regular executable, not a wrapper,
symbolic link or a binary discovered implicitly through PATH. The caller
must control the executable and its parent directories. This is not
protection against hostile concurrent filesystem replacement or arbitrary
code executing within the host process.

Operation adapters must separately authorize cluster access, credentials,
network access, post-renderers and the supplied environment. Plugins
remain disabled. Capability probes confirm CLI interfaces, not live
cluster behavior. Live lifecycle and plugin support require separate
certification.

CI downloads the pinned Linux AMD64 archive, checks its recorded SHA-256,
and runs the engine tests. The Python WorkflowForge definition is the
source of truth for the generated workflow. Local runtime validation
currently covers Darwin ARM64; Linux runtime validation is a CI gate.

References: [Helm release](https://github.com/helm/helm/releases/tag/v4.3.2)
and [Helm CLI documentation](https://helm.sh/docs/helm/).
