import { TimonelError } from '../../contracts/diagnostics.js';

const paths = Object.freeze({
  releaseName: 'Release.Name',
  releaseNamespace: 'Release.Namespace',
  releaseIsInstall: 'Release.IsInstall',
  releaseIsUpgrade: 'Release.IsUpgrade',
  releaseRevision: 'Release.Revision',
  releaseService: 'Release.Service',
  chartName: 'Chart.Name',
  chartVersion: 'Chart.Version',
  chartAppVersion: 'Chart.AppVersion',
  chartApiVersion: 'Chart.APIVersion',
  chartType: 'Chart.Type',
  chartIsRoot: 'Chart.IsRoot',
  chartDescription: 'Chart.Description',
  chartHome: 'Chart.Home',
  chartIcon: 'Chart.Icon',
  chartKubeVersion: 'Chart.KubeVersion',
  chartDeprecated: 'Chart.Deprecated',
  chartCondition: 'Chart.Condition',
  chartTags: 'Chart.Tags',
  chartSources: 'Chart.Sources',
  chartKeywords: 'Chart.Keywords',
  chartAnnotations: 'Chart.Annotations',
  chartMaintainers: 'Chart.Maintainers',
  chartDependencies: 'Chart.Dependencies',
  kubeVersion: 'Capabilities.KubeVersion.Version',
  kubeMajor: 'Capabilities.KubeVersion.Major',
  kubeMinor: 'Capabilities.KubeVersion.Minor',
  kubeGitVersion: 'Capabilities.KubeVersion.GitVersion',
  kubeString: 'Capabilities.KubeVersion.String',
  helmVersion: 'Capabilities.HelmVersion.Version',
  helmGitCommit: 'Capabilities.HelmVersion.GitCommit',
  helmGitTreeState: 'Capabilities.HelmVersion.GitTreeState',
  helmGoVersion: 'Capabilities.HelmVersion.GoVersion',
  helmKubeClientVersion: 'Capabilities.HelmVersion.KubeClientVersion',
  apiVersions: 'Capabilities.APIVersions',
  templateName: 'Template.Name',
  templateBasePath: 'Template.BasePath',
});

export type ContextMember = keyof typeof paths;
type Method =
  | 'apiHas'
  | 'subchartHas'
  | 'subchartValues'
  | 'fileGet'
  | 'fileBytes'
  | 'fileLines'
  | 'fileGlob'
  | 'fileConfig'
  | 'fileSecrets';
export type ContextReference =
  | Readonly<{ kind: 'member'; member: ContextMember }>
  | Readonly<{ kind: 'method'; method: Method; argument: string }>;

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function assetReference(path: string, glob: boolean, singleLevel: boolean): void {
  if (typeof path !== 'string' || path.length > 1024 || !path.startsWith('assets/')) invalid();
  const segments = path.slice(7).split('/');
  if (
    segments.length > 32 ||
    segments.some((part, index) => {
      if (!part || part === '.' || part === '..' || part.length > 255) return true;
      if (!glob || index !== segments.length - 1) return !/^[a-z0-9][a-z0-9_.-]*$/.test(part);
      if (part.includes('**') && (singleLevel || part !== '**')) return true;
      // No brace/bracket/escape syntax: Helm falls back to matching everything
      // when a glob cannot compile. Only a closed safe grammar is admitted.
      return !/^[a-z0-9*][a-z0-9_.*-]*$/.test(part);
    })
  )
    invalid();
}

/** @internal Lower only known built-in members and constrained method calls. */
export function serializeContext(reference: ContextReference): string {
  if (reference.kind === 'member') {
    if (!Object.hasOwn(paths, reference.member)) invalid();
    return '$.' + paths[reference.member];
  }
  const value = reference.argument;
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > 1024 ||
    Buffer.from(value, 'utf8').toString('utf8') !== value
  )
    invalid();
  const arg = JSON.stringify(value);
  switch (reference.method) {
    case 'apiHas':
      if (!/^[A-Za-z0-9][A-Za-z0-9./_-]*$/.test(value)) invalid();
      return '($.Capabilities.APIVersions.Has ' + arg + ')';
    case 'subchartHas':
    case 'subchartValues':
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 63) invalid();
      return reference.method === 'subchartHas'
        ? '(hasKey $.Subcharts ' + arg + ')'
        : '(index (index $.Subcharts ' + arg + ') "Values")';
    case 'fileGet':
    case 'fileBytes':
    case 'fileLines':
      assetReference(value, false, false);
      return (
        '($.Files.' +
        { fileGet: 'Get', fileBytes: 'GetBytes', fileLines: 'Lines' }[reference.method] +
        ' ' +
        arg +
        ')'
      );
    case 'fileGlob':
    case 'fileConfig':
    case 'fileSecrets':
      assetReference(value, true, reference.method !== 'fileGlob');
      return (
        '($.Files.Glob ' +
        arg +
        ')' +
        (reference.method === 'fileConfig'
          ? '.AsConfig'
          : reference.method === 'fileSecrets'
            ? '.AsSecrets'
            : '')
      );
    default:
      return invalid();
  }
}
