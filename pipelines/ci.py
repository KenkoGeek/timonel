"""Build and validate Timonel against the supported Node.js versions."""

from workflowforge import github_actions as gh

from _actions import CHECKOUT, SETUP_NODE, SETUP_PNPM


def build_pipeline() -> gh.Workflow:
    """Return the pull request and manual validation workflow."""
    pipeline = gh.workflow(
        name="CI",
        on=[gh.on_pull_request(branches=["next", "main"]), gh.on_workflow_dispatch()],
        concurrency=gh.Concurrency(
            group="ci-${{ github.event.pull_request.number || github.ref }}",
            cancel_in_progress=True,
        ),
        permissions=gh.TokenPermissions(contents="read"),
    )
    job = gh.job(
        name="Build (Node ${{ matrix.node }})",
        runs_on="ubuntu-latest",
        timeout_minutes=15,
        strategy=gh.strategy(
            matrix=gh.matrix(node=["22.22.2", "24.15.0", "26"]),
            fail_fast=False,
        ),
    )
    job.add_step(gh.action(CHECKOUT))
    job.add_step(gh.action(SETUP_PNPM))
    job.add_step(
        gh.action(SETUP_NODE, with_={"node-version": "${{ matrix.node }}", "cache": "pnpm"})
    )
    for command in (
        "pnpm install --frozen-lockfile --strict-peer-dependencies",
        "pnpm typecheck",
        "pnpm lint",
        "pnpm build",
    ):
        job.add_step(gh.run(command))
    job.add_step(gh.run(
        "set -eu\n"
        'dir="$RUNNER_TEMP/timonel-helm-4.3.2"\n'
        'mkdir -p "$dir"\n'
        'curl --fail --silent --show-error --location --retry 3 '
        'https://get.helm.sh/helm-v4.3.2-linux-amd64.tar.gz '
        '-o "$dir/helm.tar.gz"\n'
        'echo "d1c0278d46beab79582d7e50f5b3dc206944ba8e577cde618513fd07daa53983  '
        '$dir/helm.tar.gz" | sha256sum --check -\n'
        'tar -xzf "$dir/helm.tar.gz" -C "$dir" linux-amd64/helm\n'
        'TIMONEL_TEST_HELM="$dir/linux-amd64/helm" '
        'node --test tests/unit/helm-engine.test.ts tests/integration/helm-engine.test.ts'
    ))
    for command in ("pnpm format:check", "pnpm md:lint", "pnpm security:audit"):
        job.add_step(gh.run(command, if_condition="matrix.node == '24.15.0'"))
    pipeline.add_job("build", job)
    return pipeline
