import { contextExpression, type Expression } from './expressions.js';
import {
  serializeContext,
  type ContextReference,
  type ContextMember,
} from '../compiler/templates/context.js';

function member<T>(name: ContextMember): Expression<T> {
  return contextExpression<T>({ kind: 'member', member: name });
}
function method<T>(
  name: Extract<ContextReference, { kind: 'method' }>['method'],
  argument: string,
): Expression<T> {
  const reference = { kind: 'method', method: name, argument } as const;
  serializeContext(reference);
  return contextExpression<T>(reference);
}

declare const helmBytes: unique symbol;
/** Opaque Go byte slice, not a JS array. Helm JSON encoding is base64. */
export interface HelmBytes {
  readonly [helmBytes]: 'helm-bytes';
}

/** Helm's render-time metadata map uses capitalized Go field names. */
export interface HelmChartMaintainer {
  readonly Name: string;
  readonly Email: string;
  readonly URL: string;
}
/** Helm may rewrite names and imports during dependency processing. */
export interface HelmChartDependency {
  readonly Name: string;
  readonly Version: string;
  readonly Repository: string;
  readonly Alias: string;
  readonly Condition: string;
  readonly Enabled: boolean;
  readonly Tags: readonly string[] | null;
  readonly ImportValues: readonly unknown[] | null;
}

/** Typed deferred context for the current chart. No host discovery or implicit helper capture. */
export const HelmContext = Object.freeze({
  release: Object.freeze({
    name: member<string>('releaseName'),
    namespace: member<string>('releaseNamespace'),
    isInstall: member<boolean>('releaseIsInstall'),
    isUpgrade: member<boolean>('releaseIsUpgrade'),
    revision: member<number>('releaseRevision'),
    service: member<string>('releaseService'),
  }),
  chart: Object.freeze({
    name: member<string>('chartName'),
    version: member<string>('chartVersion'),
    appVersion: member<string>('chartAppVersion'),
    apiVersion: member<string>('chartApiVersion'),
    type: member<string>('chartType'),
    isRoot: member<boolean>('chartIsRoot'),
    description: member<string>('chartDescription'),
    home: member<string>('chartHome'),
    icon: member<string>('chartIcon'),
    kubeVersion: member<string>('chartKubeVersion'),
    deprecated: member<boolean>('chartDeprecated'),
    condition: member<string>('chartCondition'),
    tags: member<string>('chartTags'),
    sources: member<readonly string[]>('chartSources'),
    keywords: member<readonly string[]>('chartKeywords'),
    annotations: member<Readonly<Record<string, string>> | null>('chartAnnotations'),
    maintainers: member<readonly HelmChartMaintainer[]>('chartMaintainers'),
    dependencies: member<readonly HelmChartDependency[]>('chartDependencies'),
  }),
  capabilities: Object.freeze({
    kubeVersion: Object.freeze({
      version: member<string>('kubeVersion'),
      major: member<string>('kubeMajor'),
      minor: member<string>('kubeMinor'),
      gitVersion: member<string>('kubeGitVersion'),
      string: member<string>('kubeString'),
    }),
    helmVersion: Object.freeze({
      version: member<string>('helmVersion'),
      gitCommit: member<string>('helmGitCommit'),
      gitTreeState: member<string>('helmGitTreeState'),
      goVersion: member<string>('helmGoVersion'),
      kubeClientVersion: member<string>('helmKubeClientVersion'),
    }),
    apiVersions: member<readonly string[]>('apiVersions'),
    hasApi: (version: string): Expression<boolean> => method('apiHas', version),
  }),
  template: Object.freeze({
    name: member<string>('templateName'),
    basePath: member<string>('templateBasePath'),
  }),
  /** Test for an enabled subchart before accessing its declared values contract. */
  hasSubchart: (alias: string): Expression<boolean> => method('subchartHas', alias),
  subchartValues: <V extends object>(alias: string): Expression<V> =>
    method('subchartValues', alias),
  files: Object.freeze({
    get: (path: string): Expression<string> => method('fileGet', path),
    getBytes: (path: string): Expression<HelmBytes> => method('fileBytes', path),
    lines: (path: string): Expression<readonly string[]> => method('fileLines', path),
    glob: (pattern: string): Expression<Readonly<Record<string, HelmBytes>>> =>
      method('fileGlob', pattern),
    /** Single-directory patterns only; avoids duplicate basenames. */
    asConfig: (pattern: string): Expression<string> => method('fileConfig', pattern),
    /** Base64 encoding is not encryption. Single-directory patterns only. */
    asSecrets: (pattern: string): Expression<string> => method('fileSecrets', pattern),
  }),
});
