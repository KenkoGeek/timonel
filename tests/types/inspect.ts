import { inspectArtifact, type InspectOptions, type InspectReport } from 'timonel';
async function example(options: InspectOptions): Promise<InspectReport> {
  const report = await inspectArtifact(options);
  // @ts-expect-error A digest is required.
  await inspectArtifact({
    project: options.project,
    artifact: options.artifact,
    helmExecutable: options.helmExecutable,
    release: options.release,
    namespace: options.namespace,
  });
  // @ts-expect-error No arbitrary Helm arguments.
  await inspectArtifact({ ...options, args: ['--dry-run=server'] });
  // @ts-expect-error Reports are immutable.
  report.lint = 'pass';
  return report;
}
void example;
