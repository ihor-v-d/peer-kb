# Verification

## Measure retrieval on your own documents

Build the CLI with `npm run build`, then run:

```sh
python3 test/labelled-retrieval.py ./documents ./questions.csv
```

The CSV needs four columns: `file`, `question`, `answer in the file?` and `source quote`. Keep it outside the documents folder. Mark answerable rows with `yes`. The runner creates a temporary vault, raises its capacity if the selected files need more space, searches the indexed documents and reports how often the expected source ranks first or in the top five. It also checks whether a top-five passage contains the reference quotation.

## Folder sync, 22 December 2026

On macOS arm64 with Node.js 22.23.5, two separate profiles joined over stock discovery and kept one folder each in step. A guest started `peer-kb sync` before approval, received the grant and downloaded the existing files. An edit and a new Russian note travelled back, both peers found the current passages, and a replaced passage no longer appeared in search. A deletion reached the other folder. A second vault with its own folder stayed invisible to the guest.

The Node suite drives the sync engine with an in-memory vault. It covers unseen double edits, an edit against a deletion, lost records, an upload interrupted before it was recorded, a file changed while uploading, a missing or emptied folder, and hostile names from a peer. A randomized test runs three peers through edits, deletions and disconnections and checks that they converge and that no text is lost. A single-peer test runs the same command against real Core. The in-memory tests run in CI on Linux and Windows. The others run locally before a release, with `npm run test:peers`.

A separate check installs a package that claims to be version 0.0.1, lets it sync, and waits for `--auto-update` to replace it with the published release. The restarted peer then sends a new file. It passed on macOS, Linux and Windows for 0.4.0, and now runs locally before a release.

## Folder import, 4 December 2026

On macOS arm64, the installed **peer-kb 0.1.1** imported a folder containing Markdown, two PDFs, a Word document in a subfolder and a ZIP. After the process closed, fresh searches found the expected text in the Markdown, the text PDF (page 1) and the Word document. Each result had its original relative path, source ID and chunk ID. Core reported “no extractable text” for the blank PDF. The original was still available. The preview identified the ZIP as unsupported.

A real-terminal test dropped a folder path containing a space, cancelled the preview, verified that nothing was added, then repeated the drop and saved it. A native test used two Markdown files with the same basename in different folders and verified stable source IDs on retry. Another peer retrieved a nested document by its source ID and found the cited passage after joining the vault. Previewing a file against a running 0.1.0 peer returned a restart instruction and left its vault empty.

## Vault release, 4 December 2026

The following checks used the peer-kb 0.1.0 package on Apple silicon with Node.js 22.23.4. Vault and message fixtures were synthetic.

| What ran | Observed result |
| --- | --- |
| Setup prompt from the guide | Codex 0.173.0 and Claude Code 2.1.336 each installed the local archive in a clean npm prefix, installed their skill, and created a named vault. Repeating setup selected the same vault on each profile. |
| Terminal and two real peers | Opening the bare command offered create or join. The file browser previewed imported text and suggested slash commands. A guest reopened a pending invitation, received the owner's grant and searched the selected vault. A second private vault stayed inaccessible. The two peers exchanged an original and a derived note and observed revocation. |
| MsgVault 0.26.0, Telegram | The real importer loaded 125 synthetic messages. Selecting 3 February 2025 produced a 15-message preview. Saving that selection twice left one document. Another peer without MsgVault downloaded identical bytes and found the passage “seventeen minutes”, chunk `docidx-3ce23847c2525228:0`. |
| MsgVault 0.26.0, email | Account-scoped search located a two-message test thread. A date range selected one message. The preview contained its plain-text body and omitted the HTML alternative, recipients and Bcc fields. |
| Setup page and showcase | Rendered the pages at widths from 320 to 1440 pixels. Checked the copy confirmation, the selected-text fallback when the clipboard is unavailable, the reduced-motion view, the local archive URL and links in a site hosted under a path prefix. |

Both agents were given the same small `observatory.md` fixture in separate vaults. Search returned the calibration interval of **thirty-seven hours** and the **silver quartz** reference. Claude’s source was `7dac7512-63f5-4761-b7da-0958a4254c37`, chunk `docidx-f1a4fe0a529d5704:0`. The Codex sandbox retrieved source `5934857e-36f3-4622-bb1d-9b9f10a7f884`, chunk `docidx-5924faf99156f605:0`, using its writable profile while the shared model cache was read-only. Source and chunk IDs differ because each agent imported an independent copy. A one-shot CLI upload also completed indexing before closing and a fresh process found the passage.

## Earlier compatibility checks, 1 December 2026

These runs used the earlier executable name and the same pinned QVAC release family. For the latest macOS, Linux and Windows results, see the [public test runs on main](https://github.com/ihor-v-d/peer-kb/actions/workflows/test.yml?query=branch%3Amain).

| Environment | Result |
| --- | --- |
| macOS arm64, Node 22.23.4 | Actual QVAC Core and Harness started, persisted identities and returned semantic results from the local embedding model. |
| QVAC Workbench desktop 0.22.0, macOS | Downloaded the released image, opened it with temporary app and Core storage, completed onboarding without downloading a chat model, and paired the CLI using Settings → Devices → Add a device. |
| Independent CLI participants | Two separate profiles joined over stock discovery. The second had no project before a grant. After the grant both returned the same handbook source and chunk IDs. |
| Codex CLI 0.172.0 and Claude Code 2.1.333 | Both used the skill and the installed command against the synthetic Handbook project. Both returned €300, the correct original filename, source ID and chunk ID. Claude also wrote and added a sourced Markdown note at the user's explicit request. |
| Linux x64 | Installed a packed npm tarball into a clean Node 22 Debian container running amd64 under OrbStack on Apple silicon. The installed command created a workspace/project, reopened the same profile, listed documents, imported a text source, returned a semantic hit and verified the exported original byte-for-byte. |
| Windows x64 | The current Windows Server 2022 job runs the native tests, installs the packed CLI and uses it to create a fresh vault. |

## Workbench round trip

Workbench created **Workbench Handbook**, a project with zero chats. The paired CLI listed it and selected its native project ID. The desktop's **Project → Knowledge base → Add files** action imported a four-page PDF of 1,461 bytes. The paired CLI retrieved a semantic passage containing the fixture's **417 euros** allowance. It saved the original through `read --output`, and the saved bytes matched the PDF supplied to Workbench. A Markdown note added with the CLI then appeared beside the PDF in the stock desktop knowledge panel. This exercised the native UI and two distinct Corestores.

The short-page fixture also identified a citation limit. The travel sentence was on physical page 4, while Core returned one passage spanning all four pages with page 1 as its anchor. The CLI preserves the page attached to the native chunk. Verify the original for precise page quotations. A source/chunk citation can be exact even when its page anchor covers a larger passage.

A deletion in the desktop knowledge panel then propagated to the paired CLI. The removed PDF disappeared from results, and a request with its retained source ID returned `SOURCE_NOT_FOUND`. Another independently added document remained visible.

## Search while disconnected

The macOS peer reopened its existing profile and searched previously replicated documents with outbound IP traffic blocked except loopback. The cached model and passages returned the expected source. Running with an OS policy that forbids even local socket activity prevented the native networking layer from starting. Tools that sandbox local agents must permit local IPC.

A second isolation check ran on Linux x64. After retrieving, exporting and searching a source with a real embedding model, the warm peer stopped. The Docker bridge was disconnected, and a fresh CLI process reopened the stored profile and returned the same seven-day passage and chunk ID. This also exercised the public package installer outside the source checkout.

## Time to a cited result

On this Apple silicon machine, a project contained two small, already indexed Markdown documents. Timing included launching the Node CLI, loading its selected profile, embedding the query and receiving JSON. The first call to a newly started foreground peer took 1.064 s. The next nine took 45–57 ms, with a median of 47 ms. Three separate one-shot processes took 4.28–6.03 s including shutdown. Both paths returned the same two source IDs. This is a small local measurement. Corpus size, model residency, hardware and index catch-up affect the timings.

## Agent handoff

The synthetic source stated that Crimson Finch staff can claim €300 per calendar year. Both agents returned `handbook.md`, source `4a84a767-8aae-4e23-9241-5f6dbc115e0a`, chunk `docidx-f0eac97dd0ba6591:0`. These IDs identify the fixture only. Codex's first sandboxed run lost the profile environment variable and tried its default home. Supplying the intended `--profile` explicitly and allowing local IPC produced the cited answer. Claude's opt-in import returned a different source ID for its derived note. No generative model was loaded by peer-kb to produce either answer.

## Reproduce the checks

```sh
npm ci
npm test
npm run test:peers
python3 test/terminal-pty.py
npm run build:site
npm pack
```

Install the resulting tarball into a clean npm prefix to exercise the consumer path. The native runtime has a separate, pinned install because npm applies overrides from the installation root. The archive contains the native dependency manifest and lock. The installer fetches the platform dependencies.

The PTY check runs on macOS and Linux. For a manual peer exchange, open two terminals with different `--profile` directories. Create a vault on the first profile and use `/share` as its workspace administrator to issue an invitation. Join the workspace on the second profile and give its member code to the first. Choose **Approve a member code** under `/share`. Any current vault member can approve a guest who has joined the workspace. Compare source IDs, citations and a hash of the exported original. Stop the supplying peer before checking what the guest already holds. To verify another Workbench release, repeat the desktop upload, CLI search and byte comparison, then check that a CLI upload appears in the desktop.

The Node suites check the command contract, membership and artifact filters, original-availability reporting, native upload retries and conflicts, overlapping requests, new-file-only export, partial and stalled transfers, a source withdrawn mid-read, cold reopening and both skill installers. It also checks caller-side file permissions with read-only and writable profiles, compares exported bytes and checks that an interrupted or withdrawn original never reaches the export stream. The separate `test:peers` suite creates two real profiles. It verifies pre-grant denial, grant, semantic retrieval, original reads, a derived note returning to its author, and revocation learned after the reader has cached the source. It uses stock networking and a real embedding model. CI covers only the quick tests, on Linux and Windows. Run the suites with real vaults on each platform before expanding the support matrix.
