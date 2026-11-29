# Artifact filesystem boundary

The internal compiler filesystem module resolves portable relative file paths
under an explicitly selected, existing absolute project root. Parent
directories must already exist. Traversal, symbolic links below the root,
nonregular destinations, control characters and platform-specific ambiguous
path components are rejected.

Atomic writes create an exclusive temporary file in the destination directory,
with mode 0600, flush its content, and publish complete data using a hard link
for exclusive creation or rename for an explicitly approved replacement.
Failed producers and cancellation before publication preserve the destination.
Cleanup verifies the temporary file identity before unlinking it. Cleanup
errors preserve the original cause and report incomplete evidence. After
publication, incomplete cleanup does not imply that publication was rolled back.

The caller must control the directory tree against hostile concurrent changes.
Path-based Node filesystem APIs do not provide an openat-style containment
guarantee against concurrent directory substitution. This module provides
single-file atomic publication, not multi-file transactions, crash-durable
directory metadata, or preservation of existing file permissions. Local
filesystem support for hard links and atomic rename is required. Archive
extraction and archive size limits are separate responsibilities.

References: [Node filesystem API](https://nodejs.org/docs/latest-v26.x/api/fs.html)
and [Node path API](https://nodejs.org/docs/latest-v26.x/api/path.html).
