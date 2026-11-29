# Voyage and native components

A Voyage groups explicitly registered native Components. Each voyage name
and component ID is a stable lowercase alphanumeric and hyphen identifier
with a maximum length of 63 characters. Component IDs are unique within a
voyage. Registration order is preserved, and duplicate IDs or duplicate
references to the same resource chart are rejected before changing the
registry. A component's immutable chart definition may be reused.

A Component associates a validated ChartDefinition with an optional
existing cdk8s Chart owned by the caller. Registration never creates,
moves, synthesizes or modifies constructs or Kubernetes resources. The
caller retains ownership of the resource tree. Library chart definitions
cannot attach resource-emitting charts.

```typescript
import { App, Chart } from 'cdk8s';
import { Construct } from 'constructs';
import { ChartDefinition, Component, Voyage } from 'timonel';

const app = new App();
const scope = new Construct(app, 'group');
const resources = new Chart(scope, 'worker');
const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
});
const voyage = new Voyage('fleet');
const worker = voyage.add(new Component({ id: 'worker', chart, resources }));
```

The component registry is mutable only through explicit registration;
component snapshots are frozen. This task establishes native identities
and ownership, not imported chart resolution, port binding, dependency
ordering, overlays, capability selection or chart compilation.

References: [cdk8s charts](https://cdk8s.io/docs/latest/basics/chart/) and
[Constructs source](https://github.com/aws/constructs/blob/v10.8.1/src/construct.ts).
