# Timonel 4.0

<img src="assets/logo.png" alt="Timonel logo" width="180" />

**A typed, programmatic Helm compiler for Kubernetes.**

Timonel is a TypeScript-first library designed to create native Helm charts using
composable Kubernetes constructs and typed Helm expressions.

## Development status

The 4.0 compiler is under active development. This branch is not a published
release, and its public API is not yet available.

## Development

- TypeScript 7 or later
- Node.js 22, 24 or 26 (supported patch versions are defined in package.json)
- pnpm
- Helm 4 for chart validation and lifecycle operations

```bash
pnpm install --frozen-lockfile
pnpm build
```

See [AGENTS.md](AGENTS.md) for the engineering rules and the
[versioned Kubernetes authoring profiles](docs/kubernetes-schemas.md)
for the current schema-backed API and its coverage limits.

## License

See [LICENSE](LICENSE). The planned AGPL-3.0-only transition is pending the
copyright and dependency license review.
