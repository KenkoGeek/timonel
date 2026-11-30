# GitHub Actions pipelines

The Python definitions in this directory are the source of truth for GitHub
Actions. WorkflowForge and its dependencies are pinned in `uv.lock`. Install
[uv](https://docs.astral.sh/uv/) and use Python 3.13.

From the repository root, regenerate the workflows with:

```bash
uv run --project pipelines --locked workflowforge compile pipelines/ --output-dir .github/workflows --strict
```

Verify that all committed workflows match the generated output byte for byte:

```bash
uv run --project pipelines --locked python pipelines/_check.py
```

Only compile trusted Python definitions. Do not edit generated YAML manually or
run a formatter on it. Update the source and regenerate. Strict offline
validation does not certify live GitHub execution.

CI runs unit tests, real Helm integration tests and consumer declaration
checks for the supported Node matrix. A separate GitHub-hosted Linux
AMD64 job prepares pinned tools and images, then runs all repository
E2E scenarios using one disposable Kind cluster per scenario. New
top-level E2E test files are included automatically; the full Fleet
scenario remains a subsequent task. See docs/lifecycle.md for local
reproduction. Release publishing and branch protection configuration
are separate from CI generation. The CodeQL definition is unchanged.
