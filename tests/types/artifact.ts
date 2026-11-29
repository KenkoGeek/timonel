import {
  buildArtifact,
  CapabilityProfile,
  ChartDefinition,
  type BuildArtifact,
  type BuildArtifactManifest,
  type ContentDigest,
} from 'timonel';

async function example(): Promise<BuildArtifact> {
  const root = new ChartDefinition({
    kind: 'application',
    metadata: { name: 'example', version: '1.0.0' },
  });
  const result = await buildArtifact(root, {
    capabilities: new CapabilityProfile({ kubeVersion: '1.35.0' }),
  });
  const manifest: BuildArtifactManifest = result.manifest;
  const digest: ContentDigest = manifest.digest;
  const json: string = result.manifestJson;
  void digest;
  void json;
  // @ts-expect-error A capability profile is required.
  await buildArtifact(root, {});
  // @ts-expect-error The artifact manifest is immutable.
  manifest.chartPath = 'other';
  // @ts-expect-error Evidence lists are immutable.
  manifest.files.push({ path: 'fake', size: 0, digest });
  // @ts-expect-error Raw compiled files are not an authoring input.
  await buildArtifact(result.files, { capabilities: result.capabilities });
  return result;
}
void example;
