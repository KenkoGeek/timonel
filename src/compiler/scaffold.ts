import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { valid } from 'semver';
import { Voyage } from '../contracts/voyage.js';
import { TimonelError } from '../contracts/diagnostics.js';
import { projectPathSegments, writeAtomicFile } from './filesystem.js';

/** Files and directories created exclusively at the requested destination. */
export interface ScaffoldResult {
  readonly name: string;
  readonly files: readonly string[];
  readonly directories: readonly string[];
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function exact(value: unknown): string {
  if (typeof value !== 'string' || valid(value) !== value) invalid();
  return value;
}

async function projectFiles(name: string): Promise<Readonly<Record<string, string>>> {
  const metadata: unknown = JSON.parse(
    await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  if (
    typeof metadata !== 'object' ||
    metadata === null ||
    !('version' in metadata) ||
    !('devDependencies' in metadata)
  )
    invalid();
  const dev = metadata.devDependencies;
  if (typeof dev !== 'object' || dev === null || !('typescript' in dev) || !('@types/node' in dev))
    invalid();
  const packageJson = {
    name: 'voyage-' + name,
    private: true,
    type: 'module',
    scripts: { typecheck: 'tsc --noEmit' },
    dependencies: { timonel: exact(metadata.version) },
    devDependencies: {
      typescript: exact(dev.typescript),
      '@types/node': exact(dev['@types/node']),
    },
  };
  const tsconfig = {
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      noImplicitReturns: true,
      noFallthroughCasesInSwitch: true,
      verbatimModuleSyntax: true,
      forceConsistentCasingInFileNames: true,
      types: ['node'],
      noEmit: true,
    },
    include: ['voyage.ts'],
  };
  const json = (value: object) => JSON.stringify(value, null, 2) + '\n';
  return Object.freeze({
    'package.json': json(packageJson),
    'tsconfig.json': json(tsconfig),
    'voyage.ts':
      "import { Voyage } from 'timonel';\n\nexport const voyage = new Voyage(" +
      JSON.stringify(name) +
      ');\n',
    '.gitignore': 'node_modules/\ndist/\n.timonel-cache/\n',
    'README.md':
      '# ' +
      name +
      '\n\nAn empty typed Timonel Voyage.\n\n' +
      'Install the pinned dependencies explicitly. For an unpublished Timonel build,\n' +
      'use its local package archive instead of a registry release.\n\n' +
      'Run `pnpm typecheck` after installation. Define components in voyage.ts.\n' +
      'Use charts/ for source archives, generated/ for typed declarations and locks,\n' +
      'and .timonel-cache/ for verified cached content. Commit the generated locks.\n',
  });
}

function exists(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST';
}

/**
 * Create an empty typed Voyage project at an explicit, previously absent path.
 * @param name - Valid Voyage identity.
 * @param directory - Absolute normalized destination with an existing trusted parent.
 * @returns Relative paths created by the scaffold, in deterministic order.
 * @throws TimonelError for invalid input, collisions or incomplete publication.
 * @remarks Reserves the directory with exclusive mkdir and publishes files atomically.
 * No dependency installation, Helm execution, network access or overwrite option.
 * A failure after reservation may leave a partial project; nothing is recursively
 * deleted. The caller controls the parent and excludes hostile concurrent mutation.
 */
export async function scaffoldProject(name: string, directory: string): Promise<ScaffoldResult> {
  const voyage = new Voyage(name);
  if (typeof directory !== 'string' || !isAbsolute(directory) || resolve(directory) !== directory)
    invalid();
  projectPathSegments(directory.slice(parse(directory).root.length).split(sep).join('/'));
  const parent = dirname(directory);
  const supplied = await lstat(parent, { bigint: true });
  if (!supplied.isDirectory() || supplied.isSymbolicLink()) invalid();
  const canonical = await realpath(parent);
  const observed = await lstat(canonical, { bigint: true });
  if (!observed.isDirectory() || supplied.dev !== observed.dev || supplied.ino !== observed.ino)
    invalid();
  const destination = join(canonical, basename(directory));
  const files = await projectFiles(voyage.name);
  const directories = Object.freeze(['.timonel-cache', 'charts', 'generated']);
  try {
    await mkdir(destination, { recursive: false, mode: 0o700 });
  } catch (error) {
    throw new TimonelError(exists(error) ? 'BLOCKING_FINDING' : 'OPERATION_FAILED', {
      cause: error,
    });
  }
  try {
    const identity = await lstat(destination, { bigint: true });
    const verify = async () => {
      const current = await lstat(destination, { bigint: true });
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== identity.dev ||
        current.ino !== identity.ino
      )
        invalid();
    };
    for (const path of directories) {
      await verify();
      await mkdir(join(destination, path), { recursive: false, mode: 0o700 });
    }
    const paths = Object.keys(files).sort();
    for (const path of paths) {
      await verify();
      const content = files[path];
      if (content === undefined) invalid();
      await writeAtomicFile(destination, path, content);
    }
    await verify();
    return Object.freeze({ name: voyage.name, files: Object.freeze(paths), directories });
  } catch (error) {
    throw new TimonelError('INCOMPLETE_EVIDENCE', { cause: error });
  }
}
