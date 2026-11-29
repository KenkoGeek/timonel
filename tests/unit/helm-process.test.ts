import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import { TimonelError, type DiagnosticCode } from 'timonel';
import { executeProcess, type ProcessRequest } from '../../dist/integrations/helm/process.js';

function nodeRequest(script: string, args: readonly string[] = []): ProcessRequest {
  return {
    executable: process.execPath,
    args: ['--input-type=module', '-e', script, '--', ...args],
    timeoutMs: 10_000,
  };
}

function hasCode(code: DiagnosticCode): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof TimonelError);
    assert.equal(error.diagnostic.code, code);
    return true;
  };
}

test('argv is passed literally without shell expansion', async () => {
  const args = ['spaces in an argument', '$(echo injected)', '; echo injected', '*.yaml'];
  const result = await executeProcess(
    nodeRequest('console.log(JSON.stringify(process.argv.slice(1)))', args),
  );
  assert.deepEqual(JSON.parse(result.stdout), args);
});

test('inherits no parent environment and supports explicit environment', async () => {
  const name = 'TIMONEL_PROCESS_TEST_PARENT_ONLY';
  const original = process.env[name];
  process.env[name] = 'private-parent';
  try {
    const output = await executeProcess({
      ...nodeRequest(
        'console.log(process.env.TIMONEL_PROCESS_TEST_PARENT_ONLY, process.env.EXPLICIT)',
      ),
      env: { EXPLICIT: 'expected' },
    });
    assert.equal(output.stdout.trim(), 'undefined expected');
  } finally {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  }
});

test('uses the requested working directory', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'timonel-cwd-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'fixture.txt'), 'fixture');
  const output = await executeProcess({
    ...nodeRequest(
      "import {readFileSync} from 'node:fs'; console.log(readFileSync('fixture.txt','utf8'))",
    ),
    cwd: dir,
  });
  assert.equal(output.stdout.trim(), 'fixture');
});

test('successful output remains available but is not printed or serialized implicitly', async () => {
  const result = await executeProcess(
    nodeRequest("console.log('sensitive-stdout'); console.error('sensitive-stderr')"),
  );
  assert.equal(result.stdout, 'sensitive-stdout\n');
  assert.equal(result.stderr, 'sensitive-stderr\n');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { exitCode: 0 });
  assert.doesNotMatch(inspect(result, { showHidden: true }), /sensitive-/);
});

test('failed processes do not retain argv, output, environment or native error details', async () => {
  await assert.rejects(
    executeProcess({
      ...nodeRequest(
        'console.log(process.argv[1]); console.error(process.env.SECRET); process.exitCode = 7',
        ['argv-secret'],
      ),
      env: { SECRET: 'stderr-secret' },
    }),
    (error: unknown) => {
      assert.ok(error instanceof TimonelError);
      assert.equal(error.diagnostic.code, 'HELM_PROCESS_FAILED');
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(JSON.stringify(error), /argv-secret|stderr-secret/);
      assert.doesNotMatch(inspect(error, { showHidden: true }), /argv-secret|stderr-secret/);
      return true;
    },
  );
});

test('missing executable is classified without exposing its path', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'timonel-missing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(
    executeProcess({ executable: join(dir, 'private-executable'), args: [] }),
    (error: unknown) => {
      assert.ok(error instanceof TimonelError);
      assert.equal(error.diagnostic.code, 'HELM_PROCESS_START_FAILED');
      assert.doesNotMatch(inspect(error, { showHidden: true }), /private-executable/);
      return true;
    },
  );
});

test('rejects invalid paths, argv and execution budgets before launch', async () => {
  const request = nodeRequest('throw new Error("must not run")');
  const invalid: ProcessRequest[] = [
    { ...request, executable: 'node' },
    { ...request, cwd: 'relative' },
    { ...request, args: ['bad\0argument'] },
    { ...request, timeoutMs: 0 },
    { ...request, timeoutMs: 2_147_483_648 },
    { ...request, maxBufferBytes: Infinity },
    { ...request, maxBufferBytes: 0 },
    { ...request, env: { 'bad=key': 'value' } },
  ];
  for (const candidate of invalid) {
    await assert.rejects(executeProcess(candidate), hasCode('INVALID_INPUT'));
  }
});

for (const stream of ['stdout', 'stderr'] as const) {
  test(`bounds ${stream} in bytes`, async () => {
    await assert.rejects(
      executeProcess({
        ...nodeRequest(`process.${stream}.write('é'.repeat(1024))`),
        maxBufferBytes: 1024,
      }),
      hasCode('HELM_PROCESS_OUTPUT_LIMIT'),
    );
  });
}

test('deadline terminates a non-exiting process', { timeout: 10_000 }, async () => {
  await assert.rejects(
    executeProcess({ ...nodeRequest('setInterval(() => {}, 1000)'), timeoutMs: 100 }),
    hasCode('HELM_PROCESS_TIMEOUT'),
  );
});

test('pre-cancelled requests do not start a process or reveal cancellation reason', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'timonel-preabort-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, 'started');
  const controller = new AbortController();
  controller.abort(new Error('private-abort-reason'));
  await assert.rejects(
    executeProcess({
      ...nodeRequest(
        "import {writeFileSync} from 'node:fs'; writeFileSync(process.argv[1], 'started')",
        [marker],
      ),
      signal: controller.signal,
    }),
    (error: unknown) => {
      assert.ok(error instanceof TimonelError);
      assert.equal(error.diagnostic.code, 'HELM_PROCESS_CANCELLED');
      assert.doesNotMatch(inspect(error, { showHidden: true }), /private-abort-reason/);
      return true;
    },
  );
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
});

test(
  'cancellation stops a running process even if it ignores SIGTERM',
  { timeout: 15_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'timonel-abort-'));
    const marker = join(dir, 'ready');
    const controller = new AbortController();
    t.after(() => {
      controller.abort();
      return rm(dir, { recursive: true, force: true });
    });
    const pending = executeProcess({
      ...nodeRequest(
        "import {writeFileSync} from 'node:fs'; process.on('SIGTERM', () => {}); writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)",
        [marker],
      ),
      signal: controller.signal,
    });
    const assertion = assert.rejects(pending, hasCode('HELM_PROCESS_CANCELLED'));
    // Wait for the child to install its signal handler before cancelling.
    let pid: number | undefined;
    try {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
          const value = Number(await readFile(marker, 'utf8'));
          if (Number.isSafeInteger(value) && value > 0) {
            pid = value;
            break;
          }
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT')
            throw error;
        }
        await delay(25);
      }
      assert.notEqual(pid, undefined);
    } finally {
      controller.abort('private-abort-reason');
      await assertion;
    }
    if (pid !== undefined) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  },
);

for (const mode of ['false', 'throw'] as const) {
  test(`termination settles when kill returns ${mode}`, { timeout: 15_000 }, async (t) => {
    const originalKill = ChildProcess.prototype.kill;
    const children: ChildProcess[] = [];
    const mock = t.mock.method(ChildProcess.prototype, 'kill', function (this: ChildProcess) {
      children.push(this);
      if (mode === 'throw') throw new Error('private-kill-error');
      return false;
    });
    const pending = executeProcess({
      ...nodeRequest('setInterval(() => {}, 1000)'),
      timeoutMs: 100,
    });
    try {
      await assert.rejects(
        Promise.race([
          pending,
          delay(4_000, undefined, { ref: false }).then(() => {
            throw new Error('Process promise remained pending after failed termination.');
          }),
        ]),
        (error: unknown) => {
          assert.ok(error instanceof TimonelError);
          assert.equal(error.diagnostic.code, 'HELM_PROCESS_TERMINATION_FAILED');
          assert.doesNotMatch(inspect(error, { showHidden: true }), /private-kill-error/);
          return true;
        },
      );
      assert.equal(children.length, 1);
    } finally {
      mock.mock.restore();
      // The simulated OS refusal leaves the test process alive; always reap it.
      const child = children[0];
      if (child && child.exitCode === null && child.signalCode === null) {
        const closed = once(child, 'close');
        originalKill.call(child, 'SIGKILL');
        await closed;
      }
      await pending.catch(() => {});
    }
  });
}
