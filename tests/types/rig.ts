import {
  CapabilityProfile,
  ChartDefinition,
  rigChart,
  type RigProject,
  type RigResult,
  type ContentDigest,
} from 'timonel';

const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'example', version: '1.0.0' },
});
const capabilities = new CapabilityProfile({ kubeVersion: '1.35.0' });
const rig: RigProject = (environment) => ({
  chart,
  capabilities,
  overlay: { count: environment === 'production' ? 3 : 1 },
});

async function example(): Promise<RigResult> {
  const definition = await rig('production');
  const { chart: root, ...compileOptions } = definition;
  const result = await rigChart(root, compileOptions, {
    project: '/tmp/project',
    directory: 'artifacts',
    expectedFingerprint: capabilities.fingerprint,
  });
  const digest: ContentDigest = result.manifest.digest;
  void digest;
  // @ts-expect-error Raw strings are not chart definitions.
  await rigChart('raw yaml', { capabilities }, { project: '/tmp/project', directory: 'artifacts' });
  // @ts-expect-error Explicit capabilities are required.
  await rigChart(root, {}, { project: '/tmp/project', directory: 'artifacts' });
  await rigChart(
    root,
    { capabilities },
    // @ts-expect-error Fingerprint must use the digest representation.
    { project: '/tmp/project', directory: 'artifacts', expectedFingerprint: 'wrong' },
  );
  // @ts-expect-error Registration results are immutable.
  result.reused = false;
  return result;
}
void example;
