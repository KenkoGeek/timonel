# Importing existing charts

The library-first importChart API acquires local, HTTPS repository and
OCI charts with a certified Helm 4 executable and explicit cache root.
Original archives and OCI manifests are retained and verified against
the canonical dependency lock. Imported templates remain opaque.

```typescript
import { importChart, generateTypes } from 'timonel';

const chart = await importChart(
  { kind: 'local', path: 'charts/worker.tgz' },
  {
    projectRoot: '/project',
    cacheRoot: '/project/cache',
    helmExecutable: '/opt/helm/helm',
  },
);
const generated = generateTypes(chart);
const report = await chart.validate({ enabled: true });
```

A cached source uses kind cached and lockDigest, with only cacheRoot
in its options. It requires neither Helm nor network access.
Remote sources require explicit remote.allowNetwork authorization.
Origin-bound credentials remain separate from source references.

## Board command

Create the private cache and destination parent directories before
running the command. All project-relative paths are checked and
existing output files are never overwritten.

```bash
tl board charts/worker.tgz --project "$PWD" --cache "$PWD/cache" \
  --helm /opt/helm/helm --out generated/worker --json
```

The command writes generated/worker.d.ts and generated/worker.lock.json.
For remote repositories provide the HTTPS base URL, --name, --version
and --network. OCI references require --version or --manifest-digest.
Use --digest to pin archive bytes. Credentials can be read from named
environment variables via --token-env or --username-env and
--password-env. Use --ca-file for an explicit private trust bundle.

Replay a previously imported lock digest using --offline instead of
--helm and --network. Use --values with a project-relative JSON document
to validate explicit values before project output is written.
Validation does not merge defaults. Failed validation may leave verified
cache objects, but produces no project output. Incomplete schema
coverage produces exit code 4 and restricted declarations when no
invalid values were supplied. Unknown fields are not configurable.

The JSON result includes the versioned diagnostic report and, when
available, lock and declaration digests, schema coverage, validation
and output filenames. Individual output files are published atomically;
the pair is not a transaction. The caller controls project and cache
directories and coordinates concurrent writers.

See [chart acquisition](chart-acquisition.md),
[chart lock](chart-lock.md), [cache](chart-cache.md) and
[runtime validation](value-validation.md). General CLI dispatch
certification and Helm 3 migration assessment remain separate tasks.

## Import certification

The focused import acceptance suite uses one real Helm 4.3.2 package
with the supported values schema and authenticated loopback repository
and OCI Distribution endpoints. All three sources preserve identical
archive bytes, produce the same TypeScript declaration digest, and
validate typed values. The source-specific locks remain distinct while
the archive is deduplicated. Helm lint, package and template are checked
against the fixture and expected rendered ConfigMap.

Offline replay removes the local source and withdraws remote responses.
On Node runtimes supporting network permissions, a separate process
denies network and child-process access and verifies public import and
type generation for all three locks. Corrupted archive or manifest
bytes and missing cache objects fail without fallback or repair.
The focused suite also covers unsafe archives, unsupported schemas,
supplemental contracts and downstream TypeScript consumers.

This certifies the import and board capability, not commercial registry
interoperability, the full supported Node CI matrix or native chart
composition. The embark project scaffold is a separate acceptance task.
