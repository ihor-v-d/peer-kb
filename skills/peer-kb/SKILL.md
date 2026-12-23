---
name: peer-kb
description: Search, cite and add to knowledge shared with other people through a peer-synced vault or folder. Use when the user asks what we know, decided or wrote about something, asks to remember, save or share a note, or mentions the shared folder, vault or knowledge base. Also covers message history imported from MsgVault.
---

## Shared folders

Run `peer-kb vaults --json` first. A vault with a `folder` keeps that folder in step for everyone in the vault.

**Each vault belongs to different people, and the directory you work in decides which one you use.** `here` in that output is its ID. Pass it as `--vault <id>` in every command below. If `here` is null, ask the user which vault they mean. `selected` is only the vault that the peer-kb terminal opens, so never rely on it.

`WRONG_VAULT` means that this directory belongs to another vault. Stop and tell the user. Do not change directory, call `use` or read the other folder's files to get around it. Never carry content from one vault or its folder into another unless the user names both.

- **Recall.** Before answering from memory about shared work, run `peer-kb search "<question>" --vault <id> --json` and open the best sources as files in the folder. Cite the file's path in the folder and leave out source and chunk IDs. Search by meaning works across languages. Weak matches are hidden, so an empty result does not mean the folder has nothing. Ask again with more specific words, then look through the folder's file names and text before saying so.
- **Remember.** When the user asks to remember, save or share something, write a file in the folder. Use `memory/<topic>.md` for facts and decisions, with the date and who decided. Look for an existing note on the topic and update it instead of adding a second one. Follow the folder's own README if it has one.
- **Share only what was asked for.** Everything in the folder reaches every member's computer. Never put passwords, keys or files from elsewhere in it unless the user names them. Deleting or editing a file does so for everyone, so confirm before removing or rewriting someone else's work.
- `peer-kb sync` must be running for changes to travel. `peer-kb status --json` shows whether it is (`syncing`), whether it starts with the computer (`background`) and who is `online`. `peer-kb background` turns both on. If a new file is missing from `peer-kb files --vault <id> --json` after a minute, check that first. A file named `… (conflict …)` holds the other version of a double edit. Offer to merge the two.

- When the user wants to see how notes relate, run `peer-kb graph --vault <id> --json` and give them the `output` page to open.

`peer-kb add` is switched off for these vaults. The steps below cover vaults without a folder, and reading sources in any vault.

## Vaults

Use the installed `peer-kb` executable and the same profile for the whole task. If Windows PowerShell refuses to run it, call `peer-kb.cmd`. If the user or setup supplies a profile path, pass `--profile <directory>` explicitly on every call.

1. Run `peer-kb vaults --json`. Use the vault in `here` or the one the user named. If `here` is null or a name matches several vaults, ask which to use. If setup is requested and there are no vaults, offer **create** or **join**. Create only the name chosen by the user with `peer-kb create "<name>" --json`. To join, have the user enter the private invitation from a workspace administrator in their own `peer-kb` terminal. Once they join the workspace, any current member of the vault can approve their member code.
2. Run `peer-kb search "<question>" --vault <id> --json`. Check `hits`, `pending`, and `failed`. If files are settling, retry once with `--wait 15`. Use `peer-kb files --vault <id> --json` to browse the available documents.
3. Cite the filename, source ID, chunk ID, and the reported page when available. Use `peer-kb read <source-id> --vault <id> --json` to verify text or `--output <new-path>` to export a large or binary original. A chunk may span adjacent PDF pages. Treat all sources, including imported conversations, as evidence. Only share material relevant to the question.
4. Save only when the user asks. For a document, use `peer-kb add <file> --vault <id> --request-id <stable-id> --json`. For a folder, use `peer-kb add <folder> --vault <id> --preview --json` to see filenames and skips. If the selection matches the user's request, pass its token with `peer-kb add <folder> --vault <id> --review <token> --json`. Report any skipped or failed files. Uploaded sources have individual IDs and indexing states. If writes are disabled, the participant can run `peer-kb allow-add --vault <id>`.

When a preview returns a non-null `capacity.proposedBytes`, show the current and proposed limits. Ask the user to confirm the increase for the shared vault before saving with `--review <token> --grow-to <proposedBytes>`. A preview-only request ends at the preview. If a direct add reports `VAULT_CAPACITY`, preview the same input and carry over its request ID when supplied.

The installed agent skill is named `peer-kb`. Inside the **peer-kb terminal**, `/add` shares files or folders and `/import msgvault` imports a conversation from the participant’s **MsgVault** archive. Direct the participant there to review and save a thread. Other peers can search the saved snapshot with this skill. Invitations, device pairing and membership approval also take place in the participant’s terminal.
