# peer-kb

A shared vault for your terminal, Claude Code, and Codex. Add a document on one machine, find a passage on another, and cite the file it came from. Each participant runs their own peer.

[Set up with your agent](site/guide.html) · [Watch the example](showcase.html) · [Research](docs/research.md) · [Verification](docs/verification.md)

## Start here

Open the guide, click **Copy setup prompt**, and paste it into Claude Code or Codex. Your agent installs the CLI and its skill. Choose **Create a vault** or **Join with an invite** the first time. Open your vault in the terminal with one command.

```sh
peer-kb
```

Use the arrow keys to browse files and Enter to preview. Type `/` for commands. `/search` finds passages, `/add` shares a file, and `/switch` changes vaults. To invite someone, open `/share`, send the invitation privately, and approve the member code they give you. Keep a peer with the relevant data online while a guest joins or downloads a file.

![Two devices synchronizing the same vault](docs/images/peer-sync.svg)

## Use an agent

Try “Search my vault for the equipment allowance and cite the passage.” The skill picks the selected vault and returns filenames, source IDs, chunk IDs, and available page anchors. For scripts, use the same commands with `--json`.

```sh
peer-kb setup --agent codex --json  # or --agent claude
peer-kb create Handbook --json
peer-kb files --json
peer-kb search 'equipment allowance' --wait 15 --json
```

The terminal confirms each file you share. To allow unattended additions to a specific vault, run `peer-kb allow-add --vault <id>`. Turn this off with `--off`. For an agent write, use `peer-kb add ./note.md --vault <id> --request-id note-v1 --json`. The same request ID, bytes and filename can be retried safely on that profile.

![An agent follows a passage back to its source](docs/images/source-to-answer.svg)

## Bring in message history

With an existing local MsgVault archive, open `/import msgvault`. Choose the source, conversation, and optional date range. Review the text and press **S** to save it to the displayed vault. Peers can search and cite that Markdown snapshot immediately after indexing. Saving a later snapshot is an explicit action. Copies that have already reached a peer can outlive deletions in the original archive. [MsgVault source guide](https://github.com/kenn-io/msgvault/blob/v0.26.0/docs/guides/sources.md)

## Runtime and compatibility

Node.js 22.12 or later and npm are required. The package installs the pinned native QVAC runtime. Initial semantic search may download an embedding model of roughly 278 MB. `peer-kb model fetch` can prepare it in advance. When an agent can only write inside the peer profile, the CLI uses that directory for its model cache and can reuse a verified copy of the shared weight.

The terminal keeps its peer running while open. `peer-kb serve` does the same for scripts. Store a custom identity in `PEER_KB_HOME`, or use `--profile <directory>`. The default is `~/.peer-kb`. Existing `~/.peek-kb` profiles are reopened in place. If both directories exist, select one explicitly. The former command and profile environment variable are supported for existing callers.

A vault uses QVAC Core membership and encrypted replication, with a local Harness Knowledge index. Existing Workbench projects appear as vaults. To pair your **own** Workbench identity, paste its device invitation into `peer-kb pair --profile <fresh-directory>`, then list vaults and select one. A new collaborator uses **Join**, then receives a grant for the invited vault. Membership, file metadata, original bytes and search readiness can arrive at different times. Indexed passages and cached originals are available offline. [Protocol research](docs/research.md) · [Compatibility](docs/verification.md)

## Build and release

```sh
npm ci
npm run build:site
npm pack
npm test
npm run test:peers
```

Open `site/guide.html` next to the packed checkout for local setup, or run `npm install --global ./peer-kb-0.1.0.tgz`. To build a self-contained web directory, run `node site/build.mjs --public-dir <output>`.

A published GitHub release tagged `v<package version>` runs `release.yml`. It tests, packs once, attaches that tarball to the release, and publishes the same bytes to npm. Configure the repository as an npm trusted publisher for that workflow before a public release. The hosted guide derives its GitHub fallback from the repository at build time. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

[Apache 2.0](LICENSE). Downloaded model weights retain their own license terms.
