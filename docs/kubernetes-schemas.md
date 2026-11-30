# Versioned Kubernetes authoring profiles

Timonel provides 27 restricted schema-backed built-in constructors for
the exact upstream OpenAPI v3 snapshots 1.34.0, 1.35.0, 1.36.0 and 1.37.0.
They create real pinned cdk8s generated resources in the caller's scope.
The version selects the authoring contract, not a live cluster connection.

```typescript
import { App, Chart } from 'cdk8s';
import { createConfigMap, compileCdk8sChart, kubernetesSchemaEvidence } from 'timonel';

const chart = new Chart(new App(), 'application');
createConfigMap('1.37.0', chart, 'configuration', {
  metadata: { name: 'configuration' },
  data: { mode: 'production' },
  immutable: false,
});
const files = await compileCdk8sChart(chart);
const evidence = kubernetesSchemaEvidence('1.37.0', 'ConfigMap');
```

Use the same exact version in the explicit CapabilityProfile passed to the
composition compiler. Version mismatches for registered resources fail
closed. Without an explicit capability profile, the registered resource's
own schema is still validated. The constructor props type is
`KubernetesResourceProps<V, K>`; the returned class retains its real
upstream cdk8s type.

## Supported families

The following names refer to public factories prefixed with `create`.

| Family      | Kinds                                                                            |
| ----------- | -------------------------------------------------------------------------------- |
| Core        | ConfigMap, Secret, ServiceAccount, Namespace                                     |
| RBAC        | Role, ClusterRole, RoleBinding, ClusterRoleBinding                               |
| Scheduling  | PriorityClass, RuntimeClass                                                      |
| Storage     | StorageClass, VolumeAttributesClass, PersistentVolumeClaim                       |
| Workloads   | Pod, Deployment, StatefulSet, DaemonSet, Job, CronJob                            |
| Networking  | Service, NetworkPolicy, Ingress, IngressClass                                    |
| Autoscaling | HorizontalPodAutoscaler (autoscaling/v2)                                         |
| Policy      | PodDisruptionBudget, ValidatingAdmissionPolicy, ValidatingAdmissionPolicyBinding |

All other listed kinds use their stable v1 API. These are **closed
authoring subsets**, not full Kubernetes resource schemas. Authoring
requires explicit names and excludes server-owned metadata and status.
Cluster-scoped resources reject namespace. Additional properties,
unsupported schema regions, non-JSON input and map entries named
`__proto__` fail closed. A bounded synchronous validator checks authored
data before construction and synthesized data before compiler emission.
The generated binding translates selected quantity strings and
integer-or-string fields into the upstream representation.

Examples of intentional restrictions include selector-based ClusterIP
Services, selector-only NetworkPolicy peers, service-backed Ingress,
numeric five-field cron expressions, positive restricted PVC quantities,
explicit deployment/stateful set selectors, HPA resource utilization
metrics and selected CEL admission fields. StatefulSet volume claim
templates, arbitrary affinity, probes, volumes, additional metric kinds,
RuntimeClass overhead/tolerations and numerous other upstream fields
are not yet in these profiles. Kubernetes remains authoritative for
admission, controller semantics, cross-resource references and CEL.
Deferred ConfigMap values are checked for string type at Helm render
time, not by the static authoring schema for their final contents.

## Source provenance and regeneration

The tracked [source lock](../tools/kubernetes/source-lock.json) pins
144 upstream OpenAPI documents by immutable Kubernetes commit and
SHA-256. The [coverage inventory](../tools/kubernetes/coverage.json)
records root and metadata inclusion/exclusion, selected nested
projections, binding mappings, authoring and manifest digests, static
collection paths, verbs and scopes. It distinguishes declarative
candidates from operation envelopes. `kubernetesSchemaEvidence()`
exposes the selected profile's immutable identity and manifest digest.

| Exact schema version | Collection POST GVKs | Declarative candidates | Closed profiles |
| -------------------- | -------------------: | ---------------------: | --------------: |
| 1.34.0               |                   89 |                     82 |              27 |
| 1.35.0               |                   89 |                     82 |              27 |
| 1.36.0               |                   94 |                     87 |              27 |
| 1.37.0               |                   99 |                     92 |              27 |

`kubernetesApiAvailable(version, apiVersion, kind)` means a declarative
collection candidate is present in the static upstream snapshot. It
does not prove that a particular live server serves the API, that a
feature gate is enabled, or that a controller is installed. Direct
pinned cdk8s bindings remain usable under the compiler's existing
admission restrictions; they are not automatically certified against
a closed field-level profile. For explicit exact matrix releases, the
compiler rejects direct built-in resources absent from the candidate
inventory. Other capability versions are not certified by that check.

After installing pinned npm dependencies, acquire the files listed in
the lock under a source directory using the following URL form:

```text
https://raw.githubusercontent.com/kubernetes/kubernetes/<sourceCommit>/api/openapi-spec/v3/<file>
```

Store each file at `<sources>/<version>/<file>` without rewriting its
bytes. Verify its SHA-256 against the lock. The generator performs this
verification again and fails closed on mismatches. Generation itself
is offline and uses the locked local Prettier executable.

```bash
python3 tools/kubernetes/generate.py .tmp/upstream/t085
python3 tools/kubernetes/generate.py .tmp/upstream/t085 --check
pnpm run build
pnpm run typecheck:consumer
node --test tests/unit/kubernetes-schema.test.ts \
  tests/unit/kubernetes-workloads.test.ts \
  tests/unit/kubernetes-additional.test.ts
```

Do not manually edit generated contracts. Re-evaluate the binding
inventory, selected projections and semantic refinements when changing
the upstream or cdk8s pins.

## Runtime evidence and limits

The three schema E2E scenarios exercise real Helm 4.3.2 rendering,
strict server-side dry runs, negative admissions, installation,
selected readiness/controller observations and uninstall on isolated
Kind clusters. The runtime matrix uses Kubernetes 1.34.0, 1.35.0,
1.36.1 and 1.37.0. The 1.36.1 server is an explicitly documented patch
proxy for the 1.36.0 source contract, not an exact 1.36.0 server test.

The tests demonstrate selected StatefulSet and DaemonSet readiness,
Pod/Deployment readiness, Job completion, derived CronJob Job execution,
static PVC binding, PDB controller status and actual CEL policy
denial. They do not prove scheduled CronJob triggering, metrics-driven
HPA scaling, NetworkPolicy or Ingress traffic enforcement, storage
mount I/O, all RBAC authorization paths or delivery to an audit sink.
Those capabilities require separate controller-aware tests. Full
field coverage, discovery/feature gate certification and packed
consumer/release acceptance remain separate parity gates.

Official reference: [Kubernetes API](https://kubernetes.io/docs/reference/using-api/).
