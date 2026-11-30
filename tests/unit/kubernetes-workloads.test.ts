import assert from 'node:assert/strict';
import test from 'node:test';
import { App, Chart } from 'cdk8s';
import {
  compile,
  compileCdk8sChart,
  Component,
  ChartDefinition,
  CapabilityProfile,
  TimonelError,
  createPod,
  createDeployment,
  createJob,
  createService,
  createNetworkPolicy,
  createHorizontalPodAutoscaler,
  createValidatingAdmissionPolicy,
  createValidatingAdmissionPolicyBinding,
  kubernetesSchemaEvidence,
  kubernetesApiAvailable,
} from 'timonel';
import { schemaWorkloads, workloadKinds } from '../fixtures/native/schema-workloads.ts';

const versions = ['1.34.0', '1.35.0', '1.36.0', '1.37.0'] as const;
test('32 workload profiles synthesize exact GVKs, preserve scalar forms and compile deterministically', async () => {
  for (const version of versions) {
    const { chart, pod, deployment, job, service, network, hpa, policy, binding } = schemaWorkloads(
      version,
      'fixture',
      'busybox:test',
    );
    assert.deepEqual(
      chart
        .toJson()
        .map((r) => r.kind)
        .sort(),
      [...workloadKinds].sort(),
    );
    assert.deepEqual(pod.toJson().spec.containers[0].resources.requests, {
      cpu: '10m',
      memory: '8Mi',
    });
    assert.equal(
      deployment.toJson().spec.template.spec.containers[0].resources.limits.memory,
      '32Mi',
    );
    assert.equal(job.toJson().spec.template.spec.restartPolicy, 'Never');
    assert.equal(service.toJson().spec.ports[0].targetPort, 'http');
    assert.equal(service.toJson().spec.ports[1].targetPort, 8080);
    assert.equal(network.toJson().spec.ingress[0].ports[0].port, 'http');
    assert.equal(network.toJson().spec.ingress[0].ports[1].endPort, 8081);
    assert.equal(hpa.toJson().apiVersion, 'autoscaling/v2');
    assert.equal(hpa.toJson().spec.metrics[0].resource.target.averageUtilization, 80);
    assert.equal(policy.toJson().spec.validations[0].message, 'TIMONEL_SCHEMA_POLICY_DENIED');
    assert.deepEqual(binding.toJson().spec.validationActions, ['Deny']);
    for (const kind of workloadKinds) {
      const e = kubernetesSchemaEvidence(version, kind);
      assert.equal(e.version, version);
      assert.match(e.schemaDigest, /^sha256:[a-f0-9]{64}$/);
      assert.ok(kubernetesApiAvailable(version, e.apiVersion, kind));
      assert.equal(e.scope, kind.startsWith('ValidatingAdmission') ? 'Cluster' : 'Namespaced');
    }
    const definition = new ChartDefinition({
      kind: 'application',
      metadata: { name: 'fixture', version: '1.0.0' },
    });
    const components = [new Component({ id: 'fixture', chart: definition, resources: chart })];
    assert.ok(
      (
        await compile(definition, {
          components,
          capabilities: new CapabilityProfile({ kubeVersion: version }),
        })
      ).files.length,
    );
    assert.deepEqual(await compileCdk8sChart(chart), await compileCdk8sChart(chart));
  }
});

test('eight workload constructors reject invalid or excluded data before adding constructs', () => {
  const metadata = { name: 'fixture' };
  const c = { name: 'main', image: 'busybox:test' };
  const pod = { containers: [c] };
  const deployment = {
    selector: { matchLabels: { app: 'a' } },
    template: { metadata: { labels: { app: 'a' } }, spec: pod },
  };
  const rule = {
    apiGroups: [''],
    apiVersions: ['v1'],
    operations: ['CREATE'],
    resources: ['configmaps'],
    scope: 'Namespaced',
  };
  const hpa = {
    minReplicas: 1,
    maxReplicas: 2,
    scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'fixture' },
    metrics: [
      {
        type: 'Resource',
        resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 80 } },
      },
    ],
  };
  const negative = [
    [
      createDeployment,
      {
        metadata,
        spec: {
          ...deployment,
          template: {
            ...deployment.template,
            metadata: { labels: { app: 'a' }, annotations: { 'invalid key': 'value' } },
          },
        },
      },
    ],
    [
      createJob,
      {
        metadata,
        spec: {
          template: {
            metadata: { labels: { 'invalid key': 'value' } },
            spec: { ...pod, restartPolicy: 'Never' },
          },
        },
      },
    ],
    [
      createPod,
      {
        metadata,
        spec: { containers: [{ ...c, resources: { requests: { ['__proto__']: '1' } } }] },
      },
    ],
    [createPod, { metadata, spec: { containers: [] } }],
    [createPod, { metadata, spec: { containers: [c, c] } }],
    [createPod, { metadata, spec: { containers: [{ ...c, image: '' }] } }],
    [
      createPod,
      { metadata, spec: { containers: [{ ...c, resources: { requests: { cpu: '-1' } } }] } },
    ],
    [
      createPod,
      { metadata, spec: { containers: [{ ...c, resources: { requests: { cpu: 1 } } }] } },
    ],
    [createPod, { metadata, spec: { containers: [{ ...c, ports: [{ containerPort: 65536 }] }] } }],
    [createPod, { metadata, spec: { ...pod, hostNetwork: true } }],
    [createDeployment, { metadata, spec: { ...deployment, replicas: -1 } }],
    [
      createDeployment,
      { metadata, spec: { ...deployment, selector: { matchLabels: { app: 'b' } } } },
    ],
    [
      createDeployment,
      { metadata, spec: { ...deployment, progressDeadlineSeconds: 3, minReadySeconds: 3 } },
    ],
    [createJob, { metadata, spec: { template: { spec: pod } } }],
    [createJob, { metadata, spec: { template: { spec: { ...pod, restartPolicy: 'Always' } } } }],
    [
      createService,
      { metadata, spec: { selector: { app: 'a' }, ports: [{ port: 80, targetPort: 0 }] } },
    ],
    [
      createService,
      { metadata, spec: { selector: { app: 'a' }, ports: [{ port: 80, targetPort: '8080' }] } },
    ],
    [
      createService,
      { metadata, spec: { selector: { app: 'a' }, ports: [{ port: 80 }], type: 'LoadBalancer' } },
    ],
    [
      createNetworkPolicy,
      { metadata, spec: { podSelector: {}, policyTypes: ['Ingress'], egress: [{}] } },
    ],
    [
      createNetworkPolicy,
      {
        metadata,
        spec: {
          podSelector: {},
          policyTypes: ['Ingress'],
          ingress: [{ ports: [{ port: 'http', endPort: 8081 }] }],
        },
      },
    ],
    [
      createNetworkPolicy,
      {
        metadata,
        spec: {
          podSelector: {},
          policyTypes: ['Ingress'],
          ingress: [{ ports: [{ port: 8081, endPort: 8080 }] }],
        },
      },
    ],
    [createHorizontalPodAutoscaler, { metadata, spec: { ...hpa, minReplicas: 3 } }],
    [createHorizontalPodAutoscaler, { metadata, spec: { ...hpa, metrics: [] } }],
    [
      createHorizontalPodAutoscaler,
      {
        metadata,
        spec: { ...hpa, scaleTargetRef: { ...hpa.scaleTargetRef, kind: 'DaemonSet' } },
      },
    ],
    [
      createValidatingAdmissionPolicy,
      {
        metadata,
        spec: {
          failurePolicy: 'Fail',
          matchConstraints: { resourceRules: [rule] },
          validations: [],
        },
      },
    ],
    [
      createValidatingAdmissionPolicy,
      {
        metadata,
        spec: {
          failurePolicy: 'Fail',
          matchConstraints: { resourceRules: [{ ...rule, operations: ['CREATE', '*'] }] },
          validations: [{ expression: 'true' }],
        },
      },
    ],
    [
      createValidatingAdmissionPolicyBinding,
      { metadata, spec: { policyName: 'fixture', validationActions: ['Deny', 'Warn'] } },
    ],
    [
      createValidatingAdmissionPolicyBinding,
      {
        metadata: { ...metadata, namespace: 'fixture' },
        spec: { policyName: 'fixture', validationActions: ['Deny'] },
      },
    ],
  ] as const;
  for (const version of versions) {
    const chart = new Chart(new App(), 'negative');
    for (const [factory, props] of negative)
      assert.throws(
        () => Reflect.apply(factory, undefined, [version, chart, 'invalid', props]),
        TimonelError,
      );
    assert.equal(chart.node.children.length, 0);
  }
});
