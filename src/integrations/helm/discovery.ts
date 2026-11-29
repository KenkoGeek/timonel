import { compare, satisfies } from 'semver';
import { TimonelError } from '../../contracts/diagnostics.js';
import {
  exactVersion,
  ResolvedChartSource,
  snapshotSource,
  type ChartCandidate,
  type OciChartSource,
  type RepositoryChartSource,
} from '../../importer/source.js';
import { ociCandidate, ociTags, repositoryEntries } from './catalog.js';
import { ChartTransport, type RemoteTransportOptions } from './transport.js';

const MAX_OCI_CANDIDATES = 32;

/**
 * Discover immutable chart pins from an explicitly authorized remote origin.
 * @remarks A bounded complete OCI tag list is required for ranges. Exact
 * selectors and digest pins use direct manifest lookup. The caller must
 * separately acquire and admit the resolved chart archive before use.
 */
export async function discoverRemoteSource(
  source: RepositoryChartSource | OciChartSource,
  options: RemoteTransportOptions,
): Promise<ResolvedChartSource> {
  const ref = snapshotSource(source);
  if (ref.kind === 'local') throw new TimonelError('INVALID_INPUT');
  const origin =
    ref.kind === 'repository'
      ? new URL(ref.repository).origin
      : new URL(ref.reference.replace(/^oci:/, 'https:')).origin;
  const transport = new ChartTransport(origin, options);
  if (ref.kind === 'repository') {
    const entries = await repositoryEntries(transport, ref);
    const resolved = ResolvedChartSource.resolve(
      ref,
      entries.map((entry) => entry.candidate),
    );
    const matches = entries.filter((entry) => entry.candidate.version === resolved.version);
    if (
      matches.some((entry) => entry.candidate.digest !== resolved.digest) ||
      new Set(matches.map((entry) => entry.url)).size !== 1
    )
      throw new TimonelError('CHART_SOURCE_AMBIGUOUS');
    return resolved;
  }
  if (ref.manifestDigest !== undefined) {
    return ResolvedChartSource.resolve(ref, [
      await ociCandidate(transport, ref, ref.manifestDigest),
    ]);
  }
  const selector = ref.version;
  if (selector === undefined) throw new TimonelError('INVALID_INPUT');
  if (exactVersion(selector)) {
    return ResolvedChartSource.resolve(ref, [
      await ociCandidate(transport, ref, selector.replace('+', '_'), selector),
    ]);
  }
  const versions = (await ociTags(transport, ref))
    .map((tag) => tag.replace('_', '+'))
    .filter((version) => exactVersion(version) && satisfies(version, selector))
    .sort((a, b) => compare(b, a));
  // Without a content pin only the highest precedence candidates can win.
  // With a pin, lower matching versions must be considered as well.
  const highest = versions[0];
  const eligible =
    ref.digest === undefined && highest !== undefined
      ? versions.filter((version) => compare(version, highest) === 0)
      : versions;
  if (eligible.length > MAX_OCI_CANDIDATES) throw new TimonelError('CHART_ARCHIVE_LIMIT');
  const candidates: ChartCandidate[] = [];
  for (const version of eligible) {
    candidates.push(await ociCandidate(transport, ref, version.replace('+', '_'), version));
  }
  return ResolvedChartSource.resolve(ref, candidates);
}
