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
    job.add_step(gh.action(CHECKOUT, with_={"persist-credentials": False}))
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
    job.add_step(gh.run("pnpm typecheck:consumer"))
    install_helm(job)
    job.add_step(gh.run("node --test tests/unit/*.test.ts"))
    job.add_step(gh.run("node --test tests/integration/*.test.ts"))
    for command in ("pnpm format:check", "pnpm md:lint", "pnpm security:audit"):
        job.add_step(gh.run(command, if_condition="matrix.node == '24.15.0'"))
    pipeline.add_job("build", job)
    runtime = gh.job(name="Disposable Kind installation regression",
                     runs_on="ubuntu-latest", timeout_minutes=30)
    runtime.add_step(gh.action(CHECKOUT, with_={"persist-credentials": False}))
    runtime.add_step(gh.action(SETUP_PNPM))
    runtime.add_step(gh.action(SETUP_NODE, with_={"node-version": "24.15.0", "cache": "pnpm"}))
    runtime.add_step(gh.run("pnpm install --frozen-lockfile --strict-peer-dependencies"))
    runtime.add_step(gh.run("pnpm build"))
    install_helm(runtime)
    runtime.add_step(gh.run(
        'set -euo pipefail\n'
        'export TIMONEL_TEST_TOOL_DIR="$RUNNER_TEMP/timonel-kind"\n'
        'export TIMONEL_TEST_DOCKER_CONTEXT=default\n'
        'bash tests/e2e/prepare-kind.sh\n'
        'export TIMONEL_TEST_KIND="$TIMONEL_TEST_TOOL_DIR/kind"\n'
        'export TIMONEL_TEST_KUBECTL="$TIMONEL_TEST_TOOL_DIR/kubectl"\n'
        'bash tests/e2e/run-kind.sh'
    ))
    pipeline.add_job("kind-installation", runtime)
    return pipeline


def install_helm(job):
    """Install the same pinned Helm binary for both CI paths."""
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
        'echo "TIMONEL_TEST_HELM=$dir/linux-amd64/helm" >> "$GITHUB_ENV"'
    ))
