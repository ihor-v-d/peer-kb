# peer-kb quick start

Guide the user through the steps below. One computer is enough for the first citation.

## Install the CLI

Set up peer-kb on this computer using Git, Node.js 22.12 or later and npm. Reuse a matching install from the selected checkout or release, or install it using the instructions below. Verify the installation with peer-kb --version.

If the release archive is available, install it with npm.
npm install --global 'https://github.com/ihor-v-d/peer-kb/releases/download/v0.1.4/peer-kb-0.1.4.tgz'
If the release is unavailable, build from source. Clone https://github.com/ihor-v-d/peer-kb.git into a new directory. In that checkout, check that package.json names peer-kb 0.1.4. Run npm ci --ignore-scripts, then npm pack, then npm install --global ./peer-kb-0.1.4.tgz.

## Install the skill for this agent

In Codex, run peer-kb setup --agent codex --json. In Claude Code, run peer-kb setup --agent claude --json. Choose the command for the agent receiving this prompt.

## Create or join a vault

Reuse my selected vault, including on later runs. If vaults exist without a selection, ask which one to use. If I have no vaults, ask whether I want to create one or join an existing vault. If I choose create, ask for its name, then run peer-kb create "<chosen name>" --json with that name as one literal argument. If I choose join, have me run peer-kb join in my own terminal and enter the invitation from a workspace administrator at the private prompt. Once I join the workspace, have me give my member code to any current member of the vault for approval. Never ask me to paste an invitation into this conversation.

## Verify one citation

If I want to try the sample, help me add only incident-guide.md to my chosen vault. The installed package includes it at site/examples/incident-guide.md under the peer-kb directory in npm root -g. Have me open peer-kb, choose /add, enter the path, review the file and press S to save. Leave unattended writes at their current setting.

[Download the sample file](examples/incident-guide.md).

Run `peer-kb search "Which time zone does incident-guide.md use?" --vault VAULT_ID --wait 15 --json` with the selected vault ID. If it is still indexing, report that and retry once. Open a hit with `peer-kb read SOURCE_ID --vault VAULT_ID --json`, using the actual IDs. Quote the original and give the filename, source ID and chunk ID from this vault. If the passage or original is unavailable, report what you could verify.

## Try the same question on a second peer

A workspace administrator opens /share in the peer-kb terminal and sends the invitation privately. The guest uses /join and returns their member code. A current vault member approves that code in /share. Keep a peer with the data online. On the guest’s device, open the same vault, ask the same question and use the returned citation to check the original.
