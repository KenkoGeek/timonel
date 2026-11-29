"""CodeQL security analysis and result summary."""

from workflowforge import github_actions as gh

from _actions import CHECKOUT, CODEQL_REVISION, SETUP_NODE, SETUP_PNPM

SUMMARY_COMMAND = """echo "## Security Analysis Summary" >> $GITHUB_STEP_SUMMARY
echo "| Analysis | Status |" >> $GITHUB_STEP_SUMMARY
echo "|----------|--------|" >> $GITHUB_STEP_SUMMARY
echo "| CodeQL Analysis | ${{ needs.analyze.result }} |" >> $GITHUB_STEP_SUMMARY

if [[ "${{ needs.analyze.result }}" == "failure" ]]; then
  echo "❌ CodeQL analysis failed"
  exit 1
else
  echo "✅ CodeQL analysis completed successfully"
fi
"""

BUILD_COMMAND = """pnpm build
# Ensure TypeScript compilation is complete for CodeQL analysis
pnpm typecheck
"""


def build_pipeline() -> gh.Workflow:
    """Return the existing CodeQL workflow without changing its behavior."""
    pipeline = gh.workflow(
        name="CodeQL Analysis",
        on=[
            gh.on_push(branches=["main"]),
            gh.on_pull_request(branches=["main", "next"]),
            gh.on_schedule("17 8 * * 4"),
            gh.on_workflow_dispatch(
                inputs={
                    "languages": gh.DispatchInput(
                        type="choice",
                        description="Languages to analyze",
                        required=False,
                        default="javascript-typescript",
                        options=["javascript-typescript", "javascript-typescript,yaml", "all"],
                    )
                }
            ),
        ],
        concurrency=gh.Concurrency(
            group="codeql-analysis-${{ github.ref }}", cancel_in_progress=True
        ),
        permissions=gh.TokenPermissions(
            contents="read", security_events="write", actions="read"
        ),
    )
    analyze = gh.job(
        name="CodeQL Analysis",
        runs_on="ubuntu-latest",
        timeout_minutes=30,
        strategy=gh.strategy(
            matrix=gh.matrix(
                language=["javascript-typescript"],
                include=[{"language": "javascript-typescript", "build-mode": "none"}],
            ),
            fail_fast=False,
        ),
    )
    analyze.add_step(
        gh.action(CHECKOUT, name="Checkout repository", with_={"fetch-depth": 0})
    )
    analyze.add_step(
        gh.action(
            f"github/codeql-action/init@{CODEQL_REVISION}",
            name="Initialize CodeQL",
            with_={
                "languages": "${{ matrix.language }}",
                "build-mode": "${{ matrix.build-mode }}",
                "config-file": ".github/codeql/codeql-config.yml",
            },
        )
    )
    js_only = "matrix.language == 'javascript-typescript'"
    analyze.add_step(
        gh.action(
            SETUP_PNPM,
            name="Setup pnpm (for JavaScript/TypeScript)",
            step_options=gh.StepOptions(if_condition=js_only),
        )
    )
    analyze.add_step(
        gh.action(
            SETUP_NODE,
            name="Setup Node.js (for JavaScript/TypeScript)",
            with_={"node-version": "24.15.0", "check-latest": True, "cache": "pnpm"},
            step_options=gh.StepOptions(if_condition=js_only),
        )
    )
    analyze.add_step(
        gh.run(
            "pnpm install --frozen-lockfile",
            name="Install dependencies (for JavaScript/TypeScript)",
            if_condition=js_only,
        )
    )
    analyze.add_step(
        gh.run(
            BUILD_COMMAND,
            name="Build project (for JavaScript/TypeScript)",
            if_condition=js_only,
        )
    )
    analyze.add_step(
        gh.action(
            f"github/codeql-action/analyze@{CODEQL_REVISION}",
            name="Perform CodeQL Analysis",
            with_={"category": "/language:${{matrix.language}}", "upload": True},
        )
    )
    pipeline.add_job("analyze", analyze)
    summary = gh.job(
        name="Security Analysis Summary",
        runs_on="ubuntu-latest",
        needs=["analyze"],
        if_condition="always()",
        timeout_minutes=5,
    )
    summary.add_step(
        gh.run(SUMMARY_COMMAND, name="Generate security summary")
    )
    pipeline.add_job("security-summary", summary)
    return pipeline
