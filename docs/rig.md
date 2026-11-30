# Compile and register a chart

The `rigChart()` library operation and `tl rig` CLI register an immutable,
content-addressed [build artifact](build-artifact.md) in a local project
directory. They do not install anything or access a cluster. By default
they do not execute Helm. A trusted project entry may explicitly specify
helmExecutable for effective schema validation before publication;
see [chart composition](chart-composition.md#explicit-effective-values-validation).

## Project entry

Provide an explicit trusted ESM entry point exporting a typed `rig` function.
For example, extend a project's `voyage.ts` with:

```ts
import { CapabilityProfile, ChartDefinition, type RigProject } from 'timonel';

export const rig: RigProject = (environment) => {
  if (environment !== 'production' && environment !== 'qa') {
    throw new Error('Unknown environment');
  }
  return {
    chart: new ChartDefinition({
      kind: 'application',
      metadata: { name: 'example', version: '1.0.0' },
      values: { replicas: 1 },
    }),
    capabilities: new CapabilityProfile({ kubeVersion: '1.35.0' }),
    overlay: { replicas: environment === 'production' ? 3 : 1 },
  };
};
```

Use TypeScript 7 or later to typecheck the entry. The CLI evaluates the
explicit module through Node's native module loader; it does not install
dependencies, transpile non-erasable TypeScript syntax, or run a build script.
Use a compiled ESM entry if required by your project.

```bash
mkdir -p artifacts
tl rig --project "$PWD" --entry voyage.ts --env production \
  --out artifacts --offline --json
```

The output directory must exist inside the explicitly selected absolute
project directory. Descendant symlinks and unsafe relative paths are rejected.
Use `--fingerprint sha256:<hex>` to bind the build to a previously reviewed
capability fingerprint. A mismatch blocks publication. Running the same
command again reports `reused: true` only after the complete existing artifact
has been compared against a freshly rebuilt result.

Offline mode is always enabled. The standard `importChart()` implementation
from the same installed Timonel instance is restricted to verified cached
lock replay throughout entry loading, its asynchronous factory and
native construct synthesis inside `rigChart`. Fresh
local or remote acquisition is rejected, even when network access has been
explicitly requested by the entry. Acquire dependencies beforehand using
`board`; missing cached content blocks the build. The trusted project entry
is arbitrary executable Node code, not a sandbox: Timonel cannot prevent
it from independently executing external programs or accessing the network.
The library operation accepts already resolved chart definitions and
optional native component associations. Keep caller-owned construct trees
stable during compilation. It cannot constrain arbitrary author code or
actions taken before invoking it. See [native composition](chart-composition.md).

## Registry format

A successful publication creates a directory named by the lowercase
64-character hexadecimal part of the artifact SHA-256 digest:

```text
artifacts/<hex>/
  manifest.json
  chart/
    Chart.yaml
    values.yaml
    templates/
    charts/...
  evidence/
    locks/<lock-digest-hex>.json
    schemas/<schema-provenance-digest-hex>.json
    oci/<manifest-digest-hex>.json
```

Evidence directories exist only when needed. Original dependency archives
and OCI manifests are preserved; locks and schema provenance are canonical
JSON. Identical evidence is stored once. The chart directory is directly
usable by Helm; the evidence sidecars are outside it and not chart assets.
Empty native template directories allow strict Helm lint. The result
includes the project-relative artifact and chart paths and capability
fingerprint; it does not print chart values or evidence contents.
The CLI JSON result contains `report`, `digest`, `capabilityFingerprint`,
`artifactPath`, `chartPath` and `reused`. Read the registered
`manifest.json` for the full manifest; the library result includes it.

Publication uses a private same-directory staging tree and digest reservation,
then verifies the complete tree before a single directory rename. Existing
registrations are never repaired or overwritten. Cooperating concurrent
writers either verify the published result or fail closed. The project
and registry must be caller-controlled against hostile concurrent mutation.
This is atomic visibility on the supported local filesystem, not crash
durability or protection against arbitrary processes with write access.
An interrupted process can leave staging or reservation directories;
inspect them manually before removing them or retrying. Registered chart
values and original source evidence can be sensitive; keep the registry private.

The registry verifies against a rebuilt artifact, not arbitrary untrusted
manifest JSON. Use [inspect](inspect.md) for standalone admission against
a separately trusted digest and client-side Helm/policy checks. Native
construct synthesis is included for explicit component associations;
complete native chart packaging and deferred resource fields remain separate
stages. A successful registration is not approval to install.

See the [Node filesystem API](https://nodejs.org/api/fs.html),
[AsyncLocalStorage](https://nodejs.org/api/async_context.html), and
[Helm chart guide](https://helm.sh/docs/topics/charts/).
