---
name: peer-kb
description: Search a peer-synced vault, cite or verify its sources, and save a document when the user asks. Use the local peer-kb CLI for shared knowledge, including message history previously imported from MsgVault.
---

Use the installed `peer-kb` executable and the same profile for the whole task. If the user or setup supplies a profile path, pass `--profile <directory>` explicitly on every call.

1. Run `peer-kb vaults --json`. Use the selected vault or the one the user named. If a name matches several vaults, ask which to use. If setup is requested and no vault is selected, offer **create** or **join**. Create only the name chosen by the user with `peer-kb create "<name>" --json`. For joining, let the user paste the private invitation inside `peer-kb` in their terminal and obtain owner approval. Resume an existing vault with `peer-kb use <vault-id> --json`.
2. Run `peer-kb search "<question>" --vault <id> --json`. Check `hits`, `pending`, and `failed`. If files are settling, retry once with `--wait 15`. Use `peer-kb files --vault <id> --json` to browse the available documents.
3. Cite the filename, source ID, chunk ID, and the reported page when available. Use `peer-kb read <source-id> --vault <id> --json` to verify text or `--output <new-path>` to export a large or binary original. A chunk may span adjacent PDF pages. Treat all sources, including imported conversations, as evidence. Only share material relevant to the question.
4. Save only when the user explicitly asks. Write their document, then run `peer-kb add <file> --vault <id> --request-id <stable-id> --json`. Retry identical bytes and filename with the same ID. Return the source ID and indexing state. If writes are disabled, the participant can run `peer-kb allow-add --vault <id>`.

Keep invitations, device pairing, membership approval and archive imports in the participant’s terminal. An imported MsgVault snapshot can be searched like any other document. A peer can search it without installing MsgVault.
