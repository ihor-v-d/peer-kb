---
name: peer-kb
description: Search a peer-synced vault, cite or verify its sources, and save a document when the user asks. Use the local peer-kb CLI for shared knowledge, including message history previously imported from MsgVault.
---

Use the installed `peer-kb` executable and the same profile for the whole task. If the user or setup supplies a profile path, pass `--profile <directory>` explicitly on every call.

1. Run `peer-kb vaults --json`. Use the selected vault or the one the user named. If a name matches several vaults, ask which to use. If setup is requested and no vault is selected, offer **create** or **join**. Create only the name chosen by the user with `peer-kb create "<name>" --json`. To join, have the user enter the private invitation from a workspace administrator in their own `peer-kb` terminal. Once they join the workspace, any current member of the vault can approve their member code. Resume an existing vault with `peer-kb use <vault-id> --json`.
2. Run `peer-kb search "<question>" --vault <id> --json`. Check `hits`, `pending`, and `failed`. If files are settling, retry once with `--wait 15`. Use `peer-kb files --vault <id> --json` to browse the available documents.
3. Cite the filename, source ID, chunk ID, and the reported page when available. Use `peer-kb read <source-id> --vault <id> --json` to verify text or `--output <new-path>` to export a large or binary original. A chunk may span adjacent PDF pages. Treat all sources, including imported conversations, as evidence. Only share material relevant to the question.
4. Save only when the user asks. For a document, use `peer-kb add <file> --vault <id> --request-id <stable-id> --json`. For a folder, use `peer-kb add <folder> --vault <id> --preview --json` to see filenames and skips. If the selection matches the user's request, pass its token with `peer-kb add <folder> --vault <id> --review <token> --json`. Report any skipped or failed files. Uploaded sources have individual IDs and indexing states. If writes are disabled, the participant can run `peer-kb allow-add --vault <id>`.

When a preview returns a non-null `capacity.proposedBytes`, show the current and proposed limits. Ask the user to confirm the increase for the shared vault before saving with `--review <token> --grow-to <proposedBytes>`. A preview-only request ends at the preview. If a direct add reports `VAULT_CAPACITY`, preview the same input and carry over its request ID when supplied.

The installed agent skill is named `peer-kb`. Inside the **peer-kb terminal**, `/add` shares files or folders and `/import msgvault` imports a conversation from the participant’s **MsgVault** archive. Direct the participant there to review and save a thread. Other peers can search the saved snapshot with this skill. Invitations, device pairing and membership approval also take place in the participant’s terminal.
