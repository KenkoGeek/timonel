# Artifact digests

The internal compiler digest module hashes exact artifact bytes with Node's
native SHA-256 implementation. Digests use the canonical form
`sha256:<64 lowercase hexadecimal digits>`. Verification checks the format
before comparing the expected digest with the actual content digest.

Structured contracts use compact JSON with recursively sorted property names
in UTF-16 code-unit order, preserving array order and ECMAScript primitive
encoding. The serializer emits keys directly so integer-like property names
are not reordered by JavaScript object enumeration.

The supported input is a restricted RFC 8785 profile: plain data objects,
dense arrays, well-formed Unicode, finite numbers, and safe integers.
Negative zero canonicalizes to zero. Unicode normalization is not performed.
Nesting is limited to 128 levels. Cycles, proxies, accessors, hidden
properties, custom serializers, and unsupported values are rejected rather
than silently coerced. Input must already be parsed and validated; this
serializer cannot detect duplicate keys lost during parsing.

Byte digests do not normalize newlines or text encoding. Structured digests
describe canonical JSON, not the bytes of a YAML file or compressed archive.
Archive reproducibility and dependency lock verification are separate
compiler responsibilities. A digest verifies content integrity, not
authenticity or authorization.

References: [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) and
[Node crypto API](https://nodejs.org/docs/latest-v26.x/api/crypto.html).
