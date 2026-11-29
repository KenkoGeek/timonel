# Diagnostic contracts

The library exposes immutable, versioned operation reports and catalog-backed
errors. Reports use schema version 1. Consumers should branch on the outcome
or diagnostic code rather than parsing English messages.

| Outcome       | Exit code |
| ------------- | --------: |
| success       |         0 |
| failure       |         1 |
| invalid-input |         2 |
| blocked       |         3 |
| incomplete    |         4 |

When multiple diagnostics occur, failure takes precedence over invalid input,
blocked, incomplete and success, in that order. An incomplete report does
not authorize a release mutation. CLI dispatch will consume this contract
when implemented.

The catalog supplies public messages. Native error causes remain available to
library callers but are excluded from JSON; never log causes or stacks at a
public boundary. Domain adapters must register specific diagnostic codes as
they are implemented.

```typescript
import { diagnosticReport, TimonelError } from 'timonel';

const report = diagnosticReport(['INCOMPLETE_EVIDENCE']);
const error = new TimonelError('OPERATION_FAILED', {
  cause: new Error('Internal failure'),
});
```

References: [Node.js errors](https://nodejs.org/docs/latest-v22.x/api/errors.html)
and [TypeScript narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html).
