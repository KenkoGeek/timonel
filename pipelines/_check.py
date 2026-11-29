"""Verify committed workflows are exactly reproducible from the pinned compiler."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


def main() -> None:
    """Compile in an isolated directory and reject missing or changed output."""
    root = Path(__file__).resolve().parent.parent
    workflows = root / ".github" / "workflows"
    with TemporaryDirectory(prefix="timonel-workflows-") as directory:
        generated = Path(directory)
        subprocess.run(
            [
                "workflowforge", "compile", str(root / "pipelines"),
                "--output-dir", directory, "--strict",
            ],
            cwd=root,
            check=True,
        )
        actual = {path.name for path in workflows.iterdir()
                  if path.is_file() and path.suffix in {".yml", ".yaml"}}
        expected = {path.name for path in generated.iterdir()
                    if path.is_file() and path.suffix in {".yml", ".yaml"}}
        if actual != expected:
            raise SystemExit(
                f"Workflow set mismatch: missing={sorted(expected - actual)}, "
                f"unexpected={sorted(actual - expected)}"
            )
        for name in sorted(expected):
            if (generated / name).read_bytes() != (workflows / name).read_bytes():
                raise SystemExit(f"Generated workflow is out of date: {name}")
            print(f"{name}: reproducible")


if __name__ == "__main__":
    main()
