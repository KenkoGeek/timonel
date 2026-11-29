import {
  ResolvedChartSource,
  type ChartSource,
  type ChartCandidate,
  type ContentDigest,
  type OciChartSource,
} from 'timonel';

const digest: ContentDigest =
  'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const source: ChartSource = {
  kind: 'repository',
  repository: 'https://charts.example.invalid',
  name: 'worker',
  version: '^1.0.0',
};
const candidate: ChartCandidate = { name: 'worker', version: '1.2.3', digest };
const resolved: ResolvedChartSource = ResolvedChartSource.resolve(source, [candidate]);
const oci: OciChartSource = {
  kind: 'oci',
  reference: 'oci://registry.example.invalid/team/worker',
  manifestDigest: digest,
};
ResolvedChartSource.resolve(oci, [{ ...candidate, manifestDigest: digest }]);
resolved.verify(new Uint8Array());
// @ts-expect-error repository requires an explicit version selector.
const missingVersion: ChartSource = {
  kind: 'repository',
  repository: 'https://charts.example.invalid',
  name: 'worker',
};
// @ts-expect-error OCI requires an explicit version or manifest digest.
const unpinned: OciChartSource = {
  kind: 'oci',
  reference: 'oci://registry.example.invalid/team/worker',
};
// @ts-expect-error digest requires algorithm-prefixed representation.
const invalidDigest: ContentDigest = 'unprefixed';
// @ts-expect-error unknown source kind.
const unknown: ChartSource = { kind: 'git', path: 'charts/worker' };
// @ts-expect-error verified source is immutable.
resolved.version = '2.0.0';
// @ts-expect-error bytes, not string.
resolved.verify('archive');
// @ts-expect-error private constructor and brand protect resolved metadata.
const forged: ResolvedChartSource = { ...resolved };
void missingVersion;
void unpinned;
void invalidDigest;
void unknown;
void forged;
