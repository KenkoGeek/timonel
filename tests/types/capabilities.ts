import {
  CapabilityProfile,
  ChartDefinition,
  compile,
  type CompiledChart,
  type ContentDigest,
} from 'timonel';

async function example(): Promise<CompiledChart> {
  const capabilities = new CapabilityProfile({
    kubeVersion: '1.35.0',
    apiVersions: ['example.com/v1/Widget'],
  });
  const chart = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'example', version: '1.0.0' },
    values: { count: 1 },
  });
  const result = await compile(chart, { capabilities, overlay: { count: 2 } });
  const fingerprint: ContentDigest = result.capabilities.fingerprint;
  const flags: readonly string[] = result.capabilities.templateArgs();
  void fingerprint;
  void flags;
  // @ts-expect-error Compilation requires explicit capability assumptions.
  await compile(chart, {});
  // @ts-expect-error Arbitrary objects are not validated capability profiles.
  await compile(chart, { capabilities: { kubeVersion: '1.35.0' } });
  // @ts-expect-error API versions are strings, not raw resource objects.
  new CapabilityProfile({ kubeVersion: '1.35.0', apiVersions: [{ kind: 'Widget' }] });
  // @ts-expect-error The profile is immutable.
  result.capabilities.kubeVersion = 'v1.36.0';
  // @ts-expect-error Additional API versions are immutable.
  result.capabilities.apiVersions.push('v1');
  return result;
}
void example;
