import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { TestContext } from 'node:test';

/** Local deny-all API endpoint: never forwards traffic to a real Kubernetes server. */
export async function observeCluster(t: TestContext, directory: string) {
  const methods: string[] = [];
  const server = createServer((request, response) => {
    methods.push(request.method ?? 'UNKNOWN');
    request.resume();
    response.writeHead(403, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        kind: 'Status',
        apiVersion: 'v1',
        status: 'Failure',
        reason: 'Forbidden',
        code: 403,
      }),
    );
  });
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port;
  const kubeconfig = join(directory, 'observer-kubeconfig.json');
  await writeFile(
    kubeconfig,
    JSON.stringify({
      apiVersion: 'v1',
      kind: 'Config',
      clusters: [{ name: 'observer', cluster: { server: endpoint } }],
      contexts: [{ name: 'observer', context: { cluster: 'observer', user: 'observer' } }],
      users: [{ name: 'observer', user: {} }],
      'current-context': 'observer',
    }),
    { mode: 0o600 },
  );
  // Positive controls demonstrate that the recorder sees reads and attempted writes.
  // These requests hit only the in-process fake API, which rejects both.
  for (const method of ['GET', 'POST']) {
    const response = await fetch(endpoint + '/api/v1/namespaces', {
      method,
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 403);
    await response.text();
  }
  assert.deepEqual(methods, ['GET', 'POST']);
  methods.length = 0;
  return {
    environment: {
      HOME: directory,
      USERPROFILE: directory,
      KUBECONFIG: kubeconfig,
      HELM_KUBEAPISERVER: endpoint,
      HELM_NO_PLUGINS: '1',
    },
    assertNoRequests() {
      assert.deepEqual(
        methods,
        [],
        'offline command attempted to reach the supplied cluster endpoint',
      );
    },
  };
}
