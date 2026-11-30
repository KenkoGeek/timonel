# Rendered policy reports

Use the read-only policy boundary to evaluate rendered evidence. This is
not an API for authoring Kubernetes manifests.

```ts
import { evaluateRenderedPolicy, type RenderedPolicyInput } from 'timonel';

function validate(input: RenderedPolicyInput) {
  return evaluateRenderedPolicy(input, { denyInlineSecretData: true });
}
```

The input associates rendered YAML with a declared artifact digest and
capability fingerprint. The report additionally hashes the exact UTF-8
render bytes. These associations are supplied by the caller, not proof
that Helm executed or that the artifact was verified.

The mandatory rules check the supported resource envelope and duplicate
declared group, kind, name and namespace identities, ignoring API version
within a group. Generated names and differing namespaces for otherwise
identical identities yield unknown results without scope evidence.
The optional Secret rule blocks nonempty core Secret data or stringData
maps. It is disabled by default and is not general credential detection.

Rule statuses are pass, blocked and unknown; blocked takes precedence.
The diagnostic envelope uses exit codes 0, 3 and 4 respectively.
Malformed boundary inputs and exceeded admission budgets throw catalog
errors. Findings contain fixed diagnostic codes and document ordinals,
not resource names, payloads or parser exceptions.

The parser accepts a restricted YAML 1.2 core subset, without alias
expansion, custom tags, merge keys or non-string mapping keys. Unsupported
documents and list wrappers produce unknown findings. Empty documents
are ignored. Limits are 16 MiB, 10,000 documents, 250,000 visited nodes
and depth 128. This is not full Kubernetes schema validation, admission
control, namespace discovery, or a guarantee of deployment safety.
Raw render digests are integrity evidence, not a secrecy guarantee.
Keep rendered inputs private. Use [inspect](inspect.md) to verify a
registered artifact and evaluate actual certified Helm render samples.

References: [Kubernetes object names](https://kubernetes.io/docs/concepts/overview/working-with-objects/names/),
[Kubernetes Secrets](https://kubernetes.io/docs/concepts/configuration/secret/),
and [YAML parser](https://eemeli.org/yaml/).
