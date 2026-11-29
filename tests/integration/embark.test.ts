import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { ChartLock } from 'timonel';
import { chartArchive } from '../fixtures/importer/archive.ts';

const cli = resolve('dist/cli/index.js');

test('embark produces a strict downstream consumer and board works in the generated project', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'timonel-embark-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'commerce');
  const run = (args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', timeout: 30000 });
  const result = run(['embark', 'commerce', '--directory', project, '--json']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).report.schemaVersion, 1);
  const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
  const compiler = JSON.parse(await readFile(join(project, 'tsconfig.json'), 'utf8'));
  assert.equal(manifest.dependencies.timonel, '4.0.0-dev.0');
  assert.equal(manifest.devDependencies.typescript, '7.0.2');
  assert.equal(compiler.compilerOptions.strict, true);
  assert.equal(compiler.compilerOptions.exactOptionalPropertyTypes, true);
  assert.equal(compiler.compilerOptions.skipLibCheck, undefined);
  // Use the already installed exact toolchain and built package; no registry access.
  const packagePath = join(project, 'node_modules', 'timonel');
  await mkdir(join(project, 'node_modules'));
  await symlink(resolve('.'), packagePath);
  await symlink(resolve('node_modules/@types'), join(project, 'node_modules', '@types'));
  const tsc = resolve('node_modules/.bin/tsc');
  assert.match(execFileSync(tsc, ['--version'], { encoding: 'utf8' }), /Version 7\.0\.2/);
  execFileSync(tsc, ['-p', join(project, 'tsconfig.json')], {
    cwd: project,
    encoding: 'utf8',
    timeout: 30000,
  });
  const actual = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { voyage } from './voyage.ts'; console.log(JSON.stringify({name:voyage.name,count:voyage.components.length}));",
    ],
    { cwd: project, encoding: 'utf8', timeout: 15000 },
  );
  assert.deepEqual(JSON.parse(actual), { name: 'commerce', count: 0 });
  const helm = process.env.TIMONEL_TEST_HELM;
  assert.ok(helm);
  const archive = await chartArchive([
    {
      name: 'worker/values.schema.json',
      content:
        '{"type":"object","additionalProperties":false,"properties":{"enabled":{"type":"boolean"}}}',
    },
  ]);
  await writeFile(join(project, 'charts', 'worker.tgz'), archive);
  const boarded = run([
    'board',
    'charts/worker.tgz',
    '--project',
    project,
    '--cache',
    join(project, '.timonel-cache'),
    '--helm',
    helm,
    '--out',
    'generated/worker',
    '--json',
  ]);
  assert.equal(boarded.status, 0, boarded.stdout + boarded.stderr);
  const lock = ChartLock.parse(await readFile(join(project, 'generated/worker.lock.json'), 'utf8'));
  await lock.verify(archive);
  assert.match(
    await readFile(join(project, 'generated/worker.d.ts'), 'utf8'),
    /readonly "enabled"\?: boolean/,
  );
  const existing = run(['embark', 'commerce', '--directory', project, '--json']);
  assert.equal(existing.status, 3, existing.stdout + existing.stderr);
  assert.equal(
    await readFile(join(project, 'generated/worker.lock.json'), 'utf8'),
    lock.serialize(),
  );
});

test('CLI help and malformed requests have no filesystem side effects', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'timonel-embark-invalid-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = (args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', timeout: 15000 });
  const destination = join(root, 'candidate');
  assert.match(run(['--help']).stdout, /embark/);
  assert.match(run(['embark', '--help']).stdout, /--directory/);
  for (const args of [
    ['embark', 'commerce'],
    ['embark', '../bad', '--directory', destination],
    ['embark', 'commerce', '--directory', destination, '--directory', destination],
    ['embark', 'commerce', '--directory', destination, '--overwrite'],
    ['embark', 'commerce', '--directory', 'relative'],
  ]) {
    const result = run([...args, '--json']);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).report.schemaVersion, 1);
  }
  assert.deepEqual(await readdir(root), []);
});
