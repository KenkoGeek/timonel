# Build artifacts and provenance

Use `buildArtifact()` to compile chart files and produce a versioned,
immutable provenance manifest. It accepts the same chart definition and
explicit render assumptions as the chart-file compiler.

```ts
import { buildArtifact, CapabilityProfile, ChartDefinition } from 'timonel';

const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'example', version: '1.0.0' },
  values: { replicas: 1 },
});
const artifact = await buildArtifact(chart, {
  capabilities: new CapabilityProfile({
    kubeVersion: '1.35.0',
    apiVersions: ['example.com/v1/Widget'],
  }),
  overlay: { replicas: 2 },
});
const digest = artifact.manifest.digest;
const manifestJson = artifact.manifestJson;
```

The result contains the immutable compiled files, capability profile,
manifest object, and canonical JSON text. File paths are relative to the
intended `chart/` directory within a future artifact publication root.
The compiler does not create that directory or write any files.

## Digest boundaries

All digests use SHA-256 with an algorithm prefix. Structured evidence is
serialized by the compiler's restricted [RFC 8785 profile](digests.md).
Lists preserve deterministic chart-relative path order.

| Field                            | Hashed content                                                    |
| -------------------------------- | ----------------------------------------------------------------- |
| `files[].digest`                 | Exact UTF-8 file bytes or original imported archive bytes         |
| `chartDigest`                    | Canonical sorted list of file paths, byte lengths and digests     |
| `locks[].digest`                 | Verified imported ChartLock payload, including its pinned closure |
| `lockDigest`                     | Canonical sorted archive path and lock digest pairs               |
| `locks[].manifestDigest`         | Original OCI manifest digest, when applicable                     |
| `locks[].schemaProvenanceDigest` | Original imported schema and supplemental-contract provenance     |
| `capabilityFingerprint`          | Canonical explicit Helm client-side capability profile            |
| `digest`                         | Canonical manifest payload excluding its own digest               |

A native-only chart has an empty lock list and a deterministic digest of
that empty list. Repeated aliases sharing one physical archive produce
one record; separate physical placements produce separate records.
Changing an overlay can change the chart digest. Changing only the
capability profile leaves chart bytes unchanged but changes the artifact
digest. Repinning the same archive bytes changes the lock and artifact
digests without changing the chart digest. Supplemental authoring
contracts affect provenance and the artifact digest, not the original
archive or lock digest.

The manifest includes the installed Timonel package version, executing
Node.js version, certified Helm release and source revision, and declared
TypeScript build dependency. TypeScript is not executed by this API.
Helm version and revision describe the certified target, not a new
observation of an executable or cluster. The artifact digest is stable
for the same compiled files, lock and schema evidence, capabilities and
tool identities; it intentionally changes if the recorded tool version
changes.

## Scope and security

The manifest does not contain plaintext chart values, template bodies,
credentials, source URLs or build timestamps. The compiled chart files
can still contain sensitive authored data. A digest is content-integrity
evidence, not a signature, permission, or proof of safe installation.

This stage describes the in-memory chart file tree, not a repacked Helm
archive, a rendered manifest, or a complete attestation of every authoring
input. Explicit native components are synthesized before the file digests
are computed. Complete native schemas are included in the chart file
digests. An explicit helmExecutable enables effective-values
validation before synthesis. Complete deferred resource authoring remains
a separate gate. Use the [rig registry](rig.md) to
publish and verify a rebuilt artifact locally, and [inspect](inspect.md)
for admission against a separately trusted digest.
Helm can reserialize dependencies when
packaging, so the chart digest must not be described as a digest of the
resulting compressed package.

See [chart composition](chart-composition.md),
[chart locks](chart-lock.md), and [the Helm engine](helm-engine.md).
