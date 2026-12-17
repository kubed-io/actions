# Release

Creates a repo's GitHub Release from what the run contributed. The only place in the org
that names `softprops/action-gh-release`.

| Artifact name | Who uploads it | What the release does with it |
|---|---|---|
| `release-assets-<anything>` | any job in the run | every file in it is attached to the release |
| `release-notes` | the version job | its `release-notes.md` is the notes part of the body |

The suffix names the contributor (`release-assets-pypi`). Every file at any depth is attached
under its own name. Empty notes, or one file name twice, fail the job before anything is
released; no files at all is fine.

The body is the run's own badge, a badge per workflow in `badges`, the notes, the Install
section, then `footer`. The Install section is one line and one `sh` block per way in: PyPI,
uvx, Docker Hub, the release's wheel, the tag, then the MCP Registry entry and `install_note`.
It needs `pypi` or `image`; a prerelease leaves out PyPI, uvx and the registry, which never
take one. A tag with a `-` is a prerelease, never marked latest. The step summary shows the body and
the files with their size and sha256 on every run; a dry run skips only the release. Running
it again updates the same release and replaces same-name files.

````yaml
release:
  needs: [version, package, pypi]
  # a dry run skips the pypi upload, and still proves the body and the files here
  if: ${{ !cancelled() && needs.package.result == 'success' && (needs.pypi.result == 'success' || (inputs.dry_run && needs.pypi.result == 'skipped')) }}
  permissions:
    contents: write
  steps:
  - uses: kubed-io/actions/release@main
    with:
      tag: ${{ needs.version.outputs.tag }}
      dry_run: ${{ inputs.dry_run }}
      badges: |
        test.yml
        quality.yml
      pypi: my-package
      image: my-org/my-package
      mcp_registry: io.example/my-package
      install_note: 'Set `API_URL` first: [Installing](https://example.com/installing)'
````

A re-run of the release job downloads the run's artifacts again, so it works only while they
exist: the notes artifact's retention bounds the re-run window. softprops reads each file as
a glob, so a file name with `[`, `*`, `?`, `{` or a comma is not supported.

| Input | Default | |
|---|---|---|
| `tag` | | The release's name and tag |
| `token` | `github.token` | Needs `contents: write` |
| `badges` | | Workflow file names, one per line |
| `pypi` | | The PyPI distribution |
| `image` | | The Docker Hub image, no tag |
| `mcp_registry` | | The MCP Registry server name |
| `install_note` | | One line of markdown ending the Install section |
| `footer` | | Markdown after the Install section |
| `dry_run` | `false` | Compose, check and summarize, but release nothing |

Outputs: `url` (empty on a dry run), `files` (`[{name, size, sha256}]`).
