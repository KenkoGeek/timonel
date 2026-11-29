# Component dependency graphs

A DependencyGraph is an immutable snapshot of a voyage's component and
binding registries. Construct it after declaring ports and connecting the
components:

```typescript
import { DependencyGraph } from 'timonel';

// Given a populated voyage:
const graph = new DependencyGraph(voyage.components, voyage.bindings);
```

Nodes are sorted by stable component ID. Edges point from producer to
consumer, with parallel port bindings represented by one component edge.
The traversal includes independent components and orders every producer
before its consumers. Kahn's iterative algorithm seeds a FIFO queue with
sorted root IDs and processes each producer's consumers in sorted order.
The result is independent of registration order, but is not necessarily
the lexicographically smallest valid ordering.

Validation rejects duplicate component IDs and reused resource charts,
missing endpoint components or ports, mismatched port contracts, repeated
input bindings, unconnected required inputs, self-loops and longer cycles.
The graph does not mutate component registrations or construct trees,
resolve payloads, synthesize Kubernetes resources or determine release
installation ordering. Component-owned resource trees remain mutable.

The cdk8s dependency graph operates on a construct subtree and excludes
cross-scope relationships. Timonel therefore keeps a separate component
graph to support dependencies across independently owned charts and apps.
See the [cdk8s dependency graph API](https://cdk8s.io/docs/latest/reference/cdk8s/typescript/).
