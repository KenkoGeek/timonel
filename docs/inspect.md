# Inspect registered charts

The `inspectArtifact()` library operation and `tl inspect` CLI verify
a local content-addressed [rig registration](rig.md) and evaluate the
rendered output with the certified Helm 4 engine. No project entry is
executed and nothing is installed.

## CLI

Use the artifact path and expected digest recorded by a trusted build.
Do not derive the trusted digest from an untrusted manifest.

```bash
tl inspect --project "$PWD" \
  --artifact "$ARTIFACT_PATH" \
  --digest "$ARTIFACT_DIGEST" \
  --helm /absolute/path/to/helm \
  --release example --namespace default --json
```

Add `--deny-inline-secret-data` to opt into the Secret payload policy.
The release name and namespace are explicit simulated rendering inputs.
The executable must pass the existing certified Helm binary gate.

## Library

```ts
import { inspectArtifact, type InspectOptions } from 'timonel';

export async function inspectBuild(options: InspectOptions) {
  const result = await inspectArtifact(options);
  return result.report.exitCode;
}
```

The library validates the same options as the CLI. It rejects arbitrary
Helm arguments, alternate rendering flags and implicit cluster contexts.

## Verification and rendering

The adapter reconstructs the canonical version-one manifest and verifies
its digest, file inventory, byte sizes, hashes, capability fingerprint
and Helm identity. It checks the imported archive closure against each
canonical ChartLock and verifies the original OCI manifest when present.
Unexpected files, links and inconsistent evidence are rejected before
the renderer is invoked. Schema provenance sidecars are checked against
their recorded hashes; this does not independently attest the authoring
inputs that produced them.

Helm reads a private snapshot rather than the registered directory.
Schema admission conservatively rejects external references, URI scope
changes and unsupported schema dialects, including those inside imported
archives and their descendants. Affected artifacts require a supported
offline schema before they can be inspected; schema validation is not
disabled to make an inspection succeed.

The adapter runs strict lint with subcharts and the selected Kubernetes
version. It then runs two client-only renders in each of the simulated
install and upgrade modes using the same explicit capabilities. CRDs
are included. Every successful render is evaluated by the
[typed policy boundary](policy.md). Lint does not accept the template
command's additional API versions flag; the render samples do.

## Evidence and outcomes

The report contains the verified artifact digest, capability fingerprint,
release-context fingerprint, certified Helm version, lint status and
per-mode observations. The observed render digests compare the decoded
UTF-8 output text of two executions within the same mode. Different
install and upgrade outputs are expected and are not compared with
one another. Different samples within one mode produce
`INSPECT_RENDER_NONDETERMINISTIC` and incomplete evidence. Matching
samples are observations, not proof that a template is always deterministic.

| Exit code | Meaning                                                  |
| --------- | -------------------------------------------------------- |
| 0         | Selected checks and observed samples passed              |
| 1         | An operation failed, such as unsuccessful Helm execution |
| 2         | Invalid input                                            |
| 3         | Blocked integrity or policy finding                      |
| 4         | Incomplete evidence, including observed render drift     |

The standard diagnostic precedence applies when multiple findings occur.
Raw Helm stdout, stderr, manifests, values and resource names are not
included in the report. The report contains digests, which are integrity
evidence, not a secrecy guarantee. Treat original artifacts as sensitive.
Admission errors use the fixed diagnostic catalog. Failure to remove the
private snapshot is reported as incomplete evidence.

The child process uses isolated Helm configuration, no inherited environment,
plugins, dependency updates, server dry runs or DNS opt-in. The caller must
control the project tree, temporary location and certified executable against
hostile concurrent filesystem replacement. This is not an OS network or
filesystem sandbox. It does not establish live cluster compatibility,
admission success, release readiness or full Helm authoring parity.

References: [Helm template](https://helm.sh/docs/helm/helm_template/),
[Helm lint](https://helm.sh/docs/helm/helm_lint/) and
[JSON Schema references](https://json-schema.org/understanding-json-schema/structuring).
