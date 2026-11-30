import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { KubePersistentVolume, Quantity } from 'cdk8s-plus-34/lib/imports/k8s.js';
import {
  buildArtifact,
  CapabilityProfile,
  ChartDefinition,
  Component,
  createService,
  createValidatingAdmissionPolicyBinding,
  type KubernetesVersion,
} from 'timonel';
import { additionalSchemaFixture } from '../fixtures/native/schema-additional.ts';
import { connectDisposableCluster } from './support/cluster.ts';

test('T085 additional profiles on real Kubernetes', async (t) => {
  const { helm, base, namespace, image, kubeVersion, kube, kubeInput, h } =
    connectDisposableCluster('additional-schema');
  const contracts = {
    'v1.34.0': '1.34.0',
    'v1.35.0': '1.35.0',
    'v1.36.1': '1.36.0',
    'v1.37.0': '1.37.0',
  } as const satisfies Record<string, KubernetesVersion>;
  assert.ok(Object.hasOwn(contracts, kubeVersion));
  const v = contracts[kubeVersion as keyof typeof contracts];
  t.diagnostic('Exact server ' + kubeVersion + '; schema contract ' + v);
  const f = additionalSchemaFixture(v, { namespace, image });
  createService(v, f.chart, 'headless', {
    metadata: { name: 'headless', namespace },
    spec: {
      clusterIP: 'None',
      selector: { app: 'fixture' },
      ports: [{ name: 'http', port: 80, targetPort: 8080 }],
    },
  });
  createValidatingAdmissionPolicyBinding(v, f.chart, 'binding', {
    metadata: { name: 'additional-binding' },
    spec: { policyName: 'additional-policy', validationActions: ['Deny', 'Audit'] },
  });
  new KubePersistentVolume(f.chart, 'pv', {
    metadata: { name: 'additional-pv' },
    spec: {
      capacity: { storage: Quantity.fromString('2Gi') },
      accessModes: ['ReadWriteOnce'],
      storageClassName: '',
      persistentVolumeReclaimPolicy: 'Retain',
      claimRef: { name: 'pvc', namespace },
      hostPath: { path: '/tmp/timonel-fixture' },
    },
  });
  const definition = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'additional-schema', version: '1.0.0' },
  });
  const artifact = await buildArtifact(definition, {
    capabilities: new CapabilityProfile({ kubeVersion: v }),
    helmExecutable: helm,
    components: [new Component({ id: 'additional', chart: definition, resources: f.chart })],
  });
  const chart = join(base, 'additional-chart');
  for (const file of artifact.files) {
    assert.ok('content' in file);
    const dest = join(chart, file.path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, file.content);
  }
  kube('create', 'namespace', namespace);
  const expected = [
    'statefulset.apps/stateful',
    'daemonset.apps/daemon',
    'cronjob.batch/cron',
    'ingress.networking.k8s.io/ingress',
    'persistentvolumeclaim/pvc',
    'poddisruptionbudget.policy/pdb',
    'horizontalpodautoscaler.autoscaling/hpa',
    'validatingadmissionpolicy.admissionregistration.k8s.io/additional-policy',
    'validatingadmissionpolicybinding.admissionregistration.k8s.io/additional-binding',
    'service/headless',
    'persistentvolume/additional-pv',
  ];
  const dry = kubeInput(
    h('template', 'additional', chart, '--dry-run=client', '--kube-version', v),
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
  t.diagnostic('Eleven strict server-side admissions passed without persistence');
  const metadata = { name: 'invalid-fixture', namespace },
    c = { name: 'main', image },
    template = { metadata: { labels: { app: 'actual' } }, spec: { containers: [c] } };
  const invalid = [
    {
      apiVersion: 'apps/v1',
      kind: 'StatefulSet',
      metadata,
      spec: { serviceName: 'headless', selector: { matchLabels: { app: 'wrong' } }, template },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'DaemonSet',
      metadata,
      spec: { selector: { matchLabels: { app: 'wrong' } }, template },
    },
    {
      apiVersion: 'batch/v1',
      kind: 'CronJob',
      metadata,
      spec: {
        schedule: '60 * * * *',
        jobTemplate: { spec: { template: { spec: { containers: [c], restartPolicy: 'Never' } } } },
      },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'Ingress',
      metadata,
      spec: {
        defaultBackend: { service: { name: 'headless', port: { name: 'http', number: 80 } } },
      },
    },
    {
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata,
      spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '0Gi' } } },
    },
    {
      apiVersion: 'policy/v1',
      kind: 'PodDisruptionBudget',
      metadata,
      spec: { selector: { matchLabels: { app: 'fixture' } }, minAvailable: 1, maxUnavailable: 1 },
    },
  ];
  for (const manifest of invalid)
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
      /invalid|required|unsupported|not supported|forbidden/i,
      manifest.kind,
    );
  t.diagnostic('Six independent malformed manifests rejected');
  h('install', 'additional', chart, '--timeout', '120s');
  kube('rollout', 'status', 'statefulset/stateful', '--timeout=90s');
  kube('rollout', 'status', 'daemonset/daemon', '--timeout=90s');
  kube('wait', '--for=jsonpath={.status.phase}=Bound', 'pvc/pvc', '--timeout=90s');
  kube('create', 'job', 'cron-manual', '--from=cronjob/cron');
  kube('wait', '--for=condition=Complete', 'job/cron-manual', '--timeout=90s');
  assert.match(kube('logs', 'job/cron-manual'), /CRON_OK/);
  const read = (name: string) => JSON.parse(kube('get', name, '-o', 'json'));
  assert.equal(read('statefulset/stateful').spec.serviceName, 'headless');
  assert.equal(read('daemonset/daemon').status.numberReady, 1);
  assert.equal(read('cronjob/cron').spec.startingDeadlineSeconds, 2147483648);
  assert.equal(
    read('ingress/ingress').spec.rules[0].http.paths[0].backend.service.port.name,
    'http',
  );
  assert.equal(read('pvc/pvc').spec.volumeName, 'additional-pv');
  assert.equal(read('poddisruptionbudget/pdb').spec.maxUnavailable, '25%');
  kube(
    'wait',
    '--for=jsonpath={.status.currentHealthy}=1',
    'poddisruptionbudget/pdb',
    '--timeout=90s',
  );
  assert.equal(
    read('horizontalpodautoscaler/hpa').spec.behavior.scaleUp.policies[0].periodSeconds,
    15,
  );
  assert.equal(
    read('validatingadmissionpolicy/additional-policy').spec.auditAnnotations[0].key,
    'decision',
  );
  let denied = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      kube(
        'create',
        'configmap',
        'fixture-blocked',
        '--from-literal=key=value',
        '--dry-run=server',
        '-o',
        'name',
      );
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.match(error.message, /ADDITIONAL_DENIED/);
      denied = true;
      break;
    }
    await delay(500);
  }
  assert.ok(denied);
  for (const name of ['fixture-allowed', 'outside-selection'])
    assert.match(
      kube(
        'create',
        'configmap',
        name,
        '--from-literal=key=value',
        '--dry-run=server',
        '-o',
        'name',
      ),
      new RegExp('configmap/' + name),
    );
  t.diagnostic('Controller readiness, PVC binding, PDB status and CEL enforcement verified');
  kube('delete', 'job', 'cron-manual', '--wait=true', '--timeout=90s');
  h('uninstall', 'additional', '--timeout', '90s');
  for (const name of expected) {
    kube('wait', '--for=delete', name, '--timeout=90s');
    assert.equal(kube('get', name, '--ignore-not-found', '-o', 'name').trim(), '');
  }
  kube('delete', 'namespace', namespace, '--wait=true', '--timeout=90s');
  assert.equal(kube('get', 'namespace', namespace, '--ignore-not-found', '-o', 'name').trim(), '');
  t.diagnostic('Helm uninstall and asynchronous namespace removal verified');
});
