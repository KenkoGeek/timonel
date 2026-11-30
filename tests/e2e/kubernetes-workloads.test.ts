import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import {
  buildArtifact,
  CapabilityProfile,
  ChartDefinition,
  Component,
  type KubernetesVersion,
} from 'timonel';
import { schemaWorkloads } from '../fixtures/native/schema-workloads.ts';
import { connectDisposableCluster } from './support/cluster.ts';

test('T085 workload, networking, autoscaling and admission profiles on real Kubernetes', async (t) => {
  const { helm, base, namespace, image, kubeVersion, kube, kubeInput, h } =
    connectDisposableCluster('workload-schema');
  const contracts = {
    'v1.34.0': '1.34.0',
    'v1.35.0': '1.35.0',
    'v1.36.1': '1.36.0',
    'v1.37.0': '1.37.0',
  } as const satisfies Record<string, KubernetesVersion>;
  assert.ok(Object.hasOwn(contracts, kubeVersion));
  const v = contracts[kubeVersion as keyof typeof contracts];
  t.diagnostic('Exact server ' + kubeVersion + '; schema contract ' + v);
  const fixture = schemaWorkloads(v, namespace, image);
  const definition = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'workload-schema', version: '1.0.0' },
  });
  const artifact = await buildArtifact(definition, {
    capabilities: new CapabilityProfile({ kubeVersion: v }),
    helmExecutable: helm,
    components: [new Component({ id: 'workloads', chart: definition, resources: fixture.chart })],
  });
  const chart = join(base, 'workload-chart');
  for (const file of artifact.files) {
    assert.ok('content' in file);
    const dest = join(chart, file.path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, file.content);
  }
  kube('create', 'namespace', namespace);
  const rendered = h('template', 'workloads', chart, '--dry-run=client', '--kube-version', v);
  const expected = [
    'pod/schema-pod',
    'deployment.apps/schema-deployment',
    'job.batch/schema-job',
    'service/schema-service',
    'networkpolicy.networking.k8s.io/schema-network',
    'horizontalpodautoscaler.autoscaling/schema-hpa',
    'validatingadmissionpolicy.admissionregistration.k8s.io/schema-policy',
    'validatingadmissionpolicybinding.admissionregistration.k8s.io/schema-policy-binding',
  ];
  const dry = kubeInput(
    rendered,
    'create',
    '--dry-run=server',
    '--validate=strict',
    '-f',
    '-',
    '-o',
    'name',
  );
  assert.deepEqual(dry.trim().split('\n').sort(), [...expected].sort());
  for (const name of expected)
    assert.equal(kube('get', name, '--ignore-not-found', '-o', 'name').trim(), '');
  t.diagnostic('Eight strict server-side dry-run admissions passed without persistence');

  // Independent invalid requests test Kubernetes itself, not the authoring validator.
  const metadata = { name: 'schema-invalid', namespace };
  const clusterMetadata = { name: 'schema-invalid' };
  const c = { name: 'main', image };
  const spec = { containers: [c] };
  const cases = [
    { apiVersion: 'v1', kind: 'Pod', metadata, spec: { containers: [] } },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata,
      spec: {
        selector: { matchLabels: { app: 'a' } },
        template: { metadata: { labels: { app: 'b' } }, spec },
      },
    },
    {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata,
      spec: { template: { spec: { ...spec, restartPolicy: 'Always' } } },
    },
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata,
      spec: { selector: { app: 'a' }, ports: [{ port: 65536 }] },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata,
      spec: {
        podSelector: {},
        policyTypes: ['Ingress'],
        ingress: [{ ports: [{ port: 8081, endPort: 8080 }] }],
      },
    },
    {
      apiVersion: 'autoscaling/v2',
      kind: 'HorizontalPodAutoscaler',
      metadata,
      spec: {
        minReplicas: 3,
        maxReplicas: 2,
        scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'schema-deployment' },
      },
    },
    {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind: 'ValidatingAdmissionPolicy',
      metadata: clusterMetadata,
      spec: {
        failurePolicy: 'Fail',
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: [''],
              apiVersions: ['v1'],
              operations: ['CREATE'],
              resources: ['configmaps'],
              scope: 'Namespaced',
            },
          ],
        },
        validations: [{ expression: 'object.metadata.name !=' }],
      },
    },
    {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind: 'ValidatingAdmissionPolicyBinding',
      metadata: clusterMetadata,
      spec: { policyName: 'schema-policy', validationActions: ['Deny', 'Warn'] },
    },
  ];
  for (const manifest of cases)
    assert.throws(
      () =>
        kubeInput(
          JSON.stringify(manifest),
          'create',
          '--dry-run=server',
          '--validate=strict',
          '-f',
          '-',
        ),
      /invalid|required|unsupported|not supported|compilation failed/i,
      manifest.kind,
    );
  t.diagnostic('Eight independent malformed manifests rejected by server admission');

  h('install', 'workloads', chart, '--wait=watcher', '--timeout', '120s');
  kube('wait', '--for=condition=Ready', 'pod/schema-pod', '--timeout=90s');
  kube('rollout', 'status', 'deployment/schema-deployment', '--timeout=90s');
  kube('wait', '--for=condition=Complete', 'job/schema-job', '--timeout=90s');
  assert.match(kube('logs', 'job/schema-job'), /WORKLOAD_SCHEMA_JOB_OK/);
  const read = (name: string) => JSON.parse(kube('get', name, '-o', 'json'));
  assert.equal(read('pod/schema-pod').spec.containers[0].resources.requests.cpu, '10m');
  assert.equal(
    read('deployment/schema-deployment').spec.template.spec.containers[0].resources.limits.memory,
    '32Mi',
  );
  assert.equal(read('service/schema-service').spec.ports[0].targetPort, 'http');
  assert.equal(read('service/schema-service').spec.ports[1].targetPort, 8080);
  assert.equal(read('networkpolicy/schema-network').spec.ingress[0].ports[1].endPort, 8081);
  const autoscaler = read('horizontalpodautoscaler/schema-hpa');
  assert.equal(autoscaler.apiVersion, 'autoscaling/v2');
  assert.equal(autoscaler.spec.metrics[0].resource.target.averageUtilization, 80);
  assert.equal(autoscaler.spec.scaleTargetRef.name, 'schema-deployment');
  assert.equal(
    read('validatingadmissionpolicy/schema-policy').spec.validations[0].message,
    'TIMONEL_SCHEMA_POLICY_DENIED',
  );
  assert.deepEqual(
    read('validatingadmissionpolicybinding/schema-policy-binding').spec.validationActions,
    ['Deny'],
  );
  t.diagnostic(
    'Pod Ready, Deployment rollout and Job completion verified; networking/HPA/policy fields persisted',
  );

  // Admission policies are propagated asynchronously. Accept only the expected
  // policy denial; do not turn unrelated failures into evidence of enforcement.
  let denied = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      kube(
        'create',
        'configmap',
        'schema-blocked',
        '--from-literal=key=value',
        '--dry-run=server',
        '-o',
        'name',
      );
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.match(error.message, /TIMONEL_SCHEMA_POLICY_DENIED/);
      denied = true;
      break;
    }
    await delay(500);
  }
  assert.ok(denied, 'Expected CEL denial did not become active');
  assert.match(
    kube(
      'create',
      'configmap',
      'schema-allowed',
      '--from-literal=key=value',
      '--dry-run=server',
      '-o',
      'name',
    ),
    /configmap\/schema-allowed/,
  );
  t.diagnostic('CEL policy denied the selected request and admitted the allowed request');
  h('uninstall', 'workloads', '--timeout', '90s');
  for (const name of expected) {
    kube('wait', '--for=delete', name, '--timeout=90s');
    assert.equal(kube('get', name, '--ignore-not-found', '-o', 'name').trim(), '');
  }
  kube('delete', 'namespace', namespace, '--wait=true', '--timeout=90s');
  assert.equal(kube('get', 'namespace', namespace, '--ignore-not-found', '-o', 'name').trim(), '');
  t.diagnostic('Helm uninstall and asynchronous namespace removal verified');
});
