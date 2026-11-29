# Initialize a Voyage project

Use embark to create a new typed project in an explicitly selected,
previously absent directory with an existing trusted parent.

```bash
tl embark commerce --directory "$PWD/commerce" --json
```

The generated project contains voyage.ts with an empty Voyage,
package.json with exact Timonel and TypeScript versions, strict
tsconfig.json, README.md and .gitignore. The charts/, generated/
and .timonel-cache/ directories are created for source archives,
typed declarations and locks, and verified cached content.

Install dependencies explicitly. Unpublished development versions
require a locally packed Timonel package rather than a registry
installation. Run pnpm typecheck after installation. No dependency
installation, network access, Helm execution or cluster operation
is performed by embark.

The destination must be an absolute normalized path with portable
segments. Existing files, directories (including empty ones) and
symbolic links at the destination are rejected. A symbolic link as
the immediate parent is rejected. Ancestor aliases of the trusted
parent are canonicalized. The caller must control the parent and
exclude hostile concurrent filesystem mutation.

Directory reservation uses exclusive mkdir. Individual files are
published atomically without overwrite. The directory as a whole is
not a transaction: an interrupted creation can leave a partial
project. No recursive cleanup is performed. Inspect incomplete
output before selecting a new destination.

The JSON result contains the versioned diagnostic report, project
name and relative file and directory lists. Help has no side effects.
There is no overwrite option.

See [chart import](chart-import.md) for board usage and
[Node filesystem APIs](https://nodejs.org/api/fs.html) for the
filesystem primitives used by the implementation.

For local chart compilation, add a typed project entry and follow
[the rig registry workflow](rig.md).
