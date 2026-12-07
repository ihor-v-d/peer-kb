# peer-kb

A shared vault for your terminal, Claude Code, and Codex. Add a document on one machine, find a passage on another, and cite the file it came from. Each participant runs their own peer.

[Website](https://ihor-v-d.github.io/peer-kb/) · [Set up with your agent](https://ihor-v-d.github.io/peer-kb/guide.html) · [How it works](https://ihor-v-d.github.io/peer-kb/how-it-works.html) · [Watch the example](https://ihor-v-d.github.io/peer-kb/showcase.html) · [Research](docs/research.md) · [Verification](docs/verification.md)

## Start here

Open the guide, click **Copy setup prompt**, and paste it into Claude Code or Codex. Your agent installs the CLI and its skill. Choose **Create a vault** or **Join with an invite** the first time. Open your vault in the terminal with one command.

```sh
peer-kb
```

In the **peer-kb terminal**, use the arrow keys to browse files and Enter to preview. Type `/` for commands. `/search` finds passages, `/add` shares a file or folder, and `/switch` changes vaults.

To share a vault, a workspace administrator opens `/share` and sends the workspace invitation privately. Once the guest joins the workspace, any current member of the vault can open `/share` and approve the guest’s member code. The guest can then approve other workspace members for that vault. Keep a peer with the relevant data online while a guest joins or downloads a file.

![Two devices synchronizing the same vault](docs/images/peer-sync.svg)

## Use an agent

Send `$peer-kb List the files in my vault.` in a **Codex chat**, or `/peer-kb List the files in my vault.` in a **Claude Code chat**. Then ask a question about a listed document, such as “What is the equipment allowance? Cite the passage.” The skill returns the source filename, source ID, chunk ID, and page when available. [Skill list and examples](https://ihor-v-d.github.io/peer-kb/how-it-works.html#agent)

For scripts, use the CLI with `--json`.

```sh
peer-kb setup --agent codex --json  # or --agent claude
peer-kb create Handbook --json
peer-kb files --json
peer-kb search 'equipment allowance' --wait 15 --json
```

The terminal shows the files before you confirm. To allow unattended additions to a specific vault, run `peer-kb allow-add --vault <id>`. Turn this off with `--off`. For an agent write, use `peer-kb add ./note.md --vault <id> --request-id note-v1 --json`. The same request ID, bytes and filename can be retried safely on that profile.

The process that runs `peer-kb` reads import files and writes `read --output` exports with its own filesystem permissions. A running peer verifies one document at a time in memory before sharing its bytes. An agent with read-only access to the profile can connect to a running peer over local IPC and add files to vaults where the profile owner has enabled `allow-add`. A process with write access to the private profile can change that setting.

For a folder, paste or drag its path into `/add`, review the list and press **S**. Each supported file keeps its relative path and gets its own source ID. The preview lists skipped entries, including hidden files, symbolic links, `node_modules`, unsupported binaries and files over 100 MiB. To preview from a shell, run `peer-kb add ./notes --preview --json`. Repeating the same folder command reuses unchanged documents on that profile. Adding changed content without a request ID saves a new source.

A new vault starts at 1 GiB. If an import needs more space, the preview shows the new limit. Press **S** to review it, then **R** to raise the limit and save. Esc cancels. The proposed limit fits the new files, rounded up to a whole MiB. Agents need your confirmation before adding `--grow-to <proposedBytes>` to a reviewed import.

QVAC Core extracts and splits each supported document into passages, then uses the local embedding model for semantic search. Markdown, text PDFs and supported Office documents can return cited passages once indexed. Each file shows its indexing state. An accepted file with no extractable text can still be exported as an original.

![An agent follows a passage back to its source](docs/images/source-to-answer.svg)

## Bring in message history

Run **`/import msgvault` in the peer-kb terminal**. MsgVault supplies the local message archive. Choose the source, conversation, and optional date range. Review the text and press **S** to save it to the displayed vault. Peers can search and cite that Markdown snapshot after indexing. Saving a later snapshot is an explicit action. Copies that have already reached a peer can outlive deletions in the original archive. [MsgVault source guide](https://github.com/kenn-io/msgvault/blob/v0.26.0/docs/guides/sources.md)

## Runtime and compatibility

Node.js 22.12 or later and npm are required. The package installs the pinned native QVAC runtime. Initial semantic search may download an embedding model of roughly 278 MB. `peer-kb model fetch` can prepare it in advance. When an agent can only write inside the peer profile, the CLI uses that directory for its model cache and can reuse a verified copy of the shared weight.

After upgrading, restart any open peer-kb terminal or `serve` process for this profile. The terminal keeps its peer running while open. `peer-kb serve` does the same for scripts. Store a custom identity in `PEER_KB_HOME`, or use `--profile <directory>`. The default is `~/.peer-kb`. Existing `~/.peek-kb` profiles are reopened in place. If both directories exist, select one explicitly. The former command and profile environment variable are supported for existing callers.

A vault uses QVAC Core membership and encrypted replication, with a local Harness Knowledge index. Existing Workbench projects appear as vaults. To pair your **own** Workbench identity, paste its device invitation into `peer-kb pair --profile <fresh-directory>`, then list vaults and select one. A new collaborator uses **Join**, then receives a grant for the invited vault. Membership, file metadata, original bytes and search readiness can arrive at different times. Indexed passages and cached originals are available offline. [Protocol research](docs/research.md) · [Compatibility](docs/verification.md)

## Build and release

```sh
npm ci
npm run build:site
npm pack
npm test
npm run test:peers
```

Open `site/guide.html` in the packed checkout for local setup, or run `npm install --global ./peer-kb-0.1.4.tgz`. To build a self-contained web directory, run `node site/build.mjs --public-dir <output>`. Pushes to `main` publish this directory to GitHub Pages. Before a release archive is available, the hosted setup prompt can build from the exact commit used for the site.

A GitHub release tagged `v<package version>` runs `release.yml`. It tests the package and attaches the tarball to that release. The guide uses the release from the repository it was built for, or builds from the checkout you select. To also publish the same archive to npm, first establish ownership of the package, configure this repository as its trusted publisher, and set the repository variable `PUBLISH_TO_NPM` to `true`. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

[Apache 2.0](LICENSE). Downloaded model weights retain their own license terms.
