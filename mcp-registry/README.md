# MCP Registry

Lists an MCP server in the official [MCP Registry](https://registry.modelcontextprotocol.io),
logged in with the domain's DNS Ed25519 key. Two actions, one per job:

| Action | Job | What it does |
|---|---|---|
| `mcp-registry/version` | the version job, before **Bump Version** | writes the version into `server.json`: the top-level `version`, each package's `version`, each OCI identifier's tag |
| `mcp-registry` | its own job, last | checks the tag's `server.json`, validates it, logs in, and publishes |

The release commit has to carry `server.json`, so the tag points at the version the registry
gets. version-bump's `files:` input does that:

```yaml
- name: Preview
  id: preview
  uses: duplocloud/version-bump@main
  with:
    version: ${{ inputs.action }}

- uses: kubed-io/actions/mcp-registry/version@main
  with:
    version: ${{ steps.preview.outputs.version }}

- name: Bump Version
  id: bump
  uses: duplocloud/version-bump@main
  with:
    version: ${{ inputs.action }}
    files: server.json
    push: ${{ inputs.push }}
```

```yaml
registry:
  needs: [version, release, image]
  steps:
  - uses: kubed-io/actions/mcp-registry@main
    with:
      tag: ${{ needs.version.outputs.tag }}
      private_key: ${{ secrets.MCP_REGISTRY_KEY }}
      dry_run: ${{ !inputs.push }}
```

The publish fails when the tag's `server.json` is not at the tag's version: the release commit
missed it. A dry run checks out the current ref instead, stamps the tag's version there,
validates, and logs in, which proves the key against the TXT record; only the publish is
skipped.

A registry version can never be changed or withdrawn, and the registry sorts by semver. A tag
with a `-` is a prerelease and is skipped, or it would become the latest for good.

Re-run the failed job, never dispatch again: a version the registry already holds is reported
as `already-published` and the job succeeds. A new dispatch cuts a new version.

`mcp-publisher` is a pinned release, its archive checked against the sha256 in that release's
checksums, on Linux X64 or ARM64.

| Input | Default | |
|---|---|---|
| `tag` | | The release's tag |
| `private_key` | | The domain's Ed25519 private key, a PKCS#8 PEM |
| `domain` | `kubed.io` | The domain whose TXT record holds the public key |
| `dry_run` | `false` | Validate and log in, publish nothing |
| `server_json` | `server.json` | The file to publish |

Outputs: `name`, `version`, `result` (`published`, `already-published`, `dry-run`,
`skipped-prerelease`; `failed` when a step failed).

`mcp-registry/version` takes `version` (a leading `v` is dropped) and `server_json`, and
outputs the `version` it wrote.
