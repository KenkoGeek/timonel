# Component ports and bindings

Declare immutable port contracts on each native component. A port has a
semantic type identifier, direction, sensitivity and availability.
Voyage.connect requires the exact registered components and their declared
ports. Each input accepts one output; an output may feed several inputs.

Compatible ports must have matching semantic type identifiers. Secret
outputs require secret inputs. Optional outputs cannot satisfy required
inputs. Literal contracts are checked by TypeScript; runtime validation
also checks widened types and JavaScript inputs.

Call validateBindings to reject unconnected required inputs. Optional
inputs may remain disconnected. Bindings contain only endpoint metadata,
not payloads or resource trees. Sensitivity is a declared classification,
not encryption, secret resolution or automatic detection of credentials.
Do not put secrets in identifiers.

Graph cycle detection, payload resolution and rendering remain separate
compiler stages.

References: [TypeScript utility types](https://www.typescriptlang.org/docs/handbook/utility-types.html#noinfertype)
and [Kubernetes Secrets](https://kubernetes.io/docs/concepts/configuration/secret/).
