# Helm subprocess boundary

Internal Helm adapters use the native Node.js `execFile` API with an absolute
executable path, a separate argument vector and no shell. The parent environment
is not inherited; adapters supply an explicit, operation-specific environment.
Credentials must not be passed through command arguments. The default execution
deadline is 30 seconds, and the default limit is 16 MiB per output stream.

Successful stdout and stderr are sensitive internal data. JSON serialization
exposes only success metadata. Native process errors, arguments, stderr and
cancellation reasons are never copied into diagnostics.

Timeout or cancellation attempts to stop the direct process and closes its
pipes. If the signal fails or termination is not confirmed within five seconds,
the result is `HELM_PROCESS_TERMINATION_FAILED` (incomplete evidence).
Do not assume the process stopped or automatically retry a mutation.

This boundary is not a sandbox or process-tree supervisor. The engine and
operation adapters must authorize plugins, post-renderers, network access,
credentials and cluster mutations separately. Helm version certification
belongs to the engine gate (T100).

References: [Node.js child process API](https://nodejs.org/docs/latest-v22.x/api/child_process.html)
and [Node.js v22.22.2 process implementation](https://github.com/nodejs/node/blob/v22.22.2/lib/internal/child_process.js).
