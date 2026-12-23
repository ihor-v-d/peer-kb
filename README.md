# peer-kb

A peer-to-peer vault for Claude Code and Codex. Add a document on one laptop, then search it locally and cite the original on another.

## Quick start with your agent

**Paste this message into Claude Code or Codex.** Your agent installs the CLI and the skill for the chat you’re using.

```text
Install peer-kb and its skill for this agent.
Read https://ihor-v-d.github.io/peer-kb/start.md
Help me create or join a vault and verify my first citation.
```

[Copy the message on the website](https://ihor-v-d.github.io/peer-kb/guide.html) · [Read the steps](site/start.md) · [See the peer network](#how-the-holepunch-peer-network-works)

## Install in a terminal

Use Git, Node.js 22.12 or later, and npm.

```sh
git clone --depth 1 https://github.com/ihor-v-d/peer-kb.git
cd peer-kb
npm ci --ignore-scripts
npm install --global "./$(npm pack --silent)"
peer-kb --version
```

Run the skill command for your agent, then launch `peer-kb` in your terminal. Choose **Create a vault** or **Join with an invite**. Once the vault opens, try the matching chat message.

| Agent | Terminal command | First chat message |
| --- | --- | --- |
| Claude Code | `peer-kb setup --agent claude` | `/peer-kb List the files in my vault.` |
| Codex | `peer-kb setup --agent codex` | `$peer-kb List the files in my vault.` |

## Sync a folder

Pair a vault with a folder and work with ordinary files. New files, edits and deletions reach everyone in the vault, and agents can search the latest version.

```sh
peer-kb sync ./team-notes
```

On macOS and Windows, sync then runs in the background and starts with the computer. Only that folder is shared. Use another vault and folder for other people. Commands follow the folder you are in and [refuse to touch another vault](docs/guide.md#several-vaults-on-one-computer). [How folder sync handles conflicts and deletions](docs/guide.md#keep-a-folder-in-sync)

`peer-kb status` shows who is online. `peer-kb graph` opens a map of the files, connected by meaning. [Which servers are involved](docs/guide.md#which-servers-are-involved)

## How the Holepunch peer network works

Hyperswarm finds peers on the same discovery topic through HyperDHT. When their networks allow it, the peers connect directly over a Noise-encrypted channel. Corestore replicates signed Hypercore logs over that connection.

![Both laptops contact HyperDHT for discovery. A separate, direct Noise-encrypted connection carries vault data between the laptops.](docs/images/peer-sync.svg)

To share access, a workspace admin sends a private invitation. Once the guest joins, a vault member approves their member code in `/share`. Keep a peer with the data online while the guest catches up.

![A file record makes the name visible. An indexing peer shares passages and embeddings for local search. Hyperblobs supplies missing original bytes from a reachable peer.](docs/images/file-sync.svg)

## Try it on two devices

On the first peer, open `/add`, select `site/examples/incident-guide.md`, and press **S**. [Get the sample file](https://ihor-v-d.github.io/peer-kb/examples/incident-guide.md)

Once the sample is indexed on the second peer, ask Claude Code. In Codex, start with `$peer-kb`.

```text
/peer-kb Which time zone does incident-guide.md use? Quote the passage and cite the file.
```

The citation should lead to “Record every incident timestamp in UTC.” You can also save a note with that citation for the next shift. [Watch the handoff](https://ihor-v-d.github.io/peer-kb/showcase.html)

![Ada’s agent checks the original incident guide and saves a cited handoff that Ben can read on his peer.](docs/images/source-to-answer.svg)

[CLI guide](docs/guide.md) · [Agent skills and MsgVault](https://ihor-v-d.github.io/peer-kb/how-it-works.html#agent) · [Holepunch stack and protocol notes](docs/research.md#hypercore-and-its-companion-libraries) · [Verification](docs/verification.md) · [Apache 2.0](LICENSE)
