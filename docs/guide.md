# Use peer-kb

If you already have the repository open in Claude Code or Codex, paste this message.

```text
Read site/start.md in this checkout. Install peer-kb and its skill for this agent.
Help me create or join a vault and verify my first citation.
```

Starting without a checkout? The setup page has a message you can copy and terminal install commands. [Open setup](../site/guide.html) · [Read the agent instructions](../site/start.md)

## Browse, share and import

Run `peer-kb`. Use the arrow keys to browse files, **Enter** to preview one, or `/` to see commands. A workspace admin can use `/share` to issue a private invitation. After the guest joins, any current vault member can approve their member code in `/share`. The new member can then approve others for that vault.

Use `/add` for a file or folder. The preview shows relative paths and skips hidden entries, symbolic links, `node_modules`, unsupported files and files over 100 MiB. A vault starts at 1 GiB. If the import needs more room, **S** shows the proposed limit and **R** confirms it. Importing the same folder again reuses unchanged documents on that profile.

Use `/import msgvault` in the peer-kb terminal to review one local conversation and save it as Markdown. Later edits or deletions in the archive do not retract copies that peers have received. [MsgVault source guide](https://github.com/kenn-io/msgvault/blob/v0.26.0/docs/guides/sources.md)

## Keep a folder in sync

`peer-kb sync` keeps one ordinary folder in step with one vault. New files, edits and deletions travel both ways, and each file stays searchable in its latest version.

```sh
peer-kb create "Team notes"
peer-kb sync ./team-notes
```

On macOS and Windows, that is all. Sync keeps running in the background, starts with the computer and installs new releases by itself. You can close the window.

A guest runs `peer-kb join`, then `peer-kb sync <folder>`. The command shows their member code. The files arrive after a vault member approves it.

- **Only that folder is shared.** The vault refuses `add` for files from anywhere else. Links, hidden files, `node_modules` and unfinished downloads stay local.
- **Separate people, separate vaults.** Create another vault and pass `--vault <id>` with another folder. Folders cannot overlap, and members of one vault cannot see the other. [How commands choose a vault](#several-vaults-on-one-computer)
- **It runs by itself.** A change reaches everyone who is online within seconds. If the network changes or the computer was asleep, peer-kb connects again on its own.
- **People can be offline.** The engine's helper servers keep encrypted copies, so others can catch up while your computer is off. Your upload has to finish first. `peer-kb status` shows when it has.
- **Any file up to 100 MiB.** Images, archives and other files without text are shared but do not appear in search.
- **Nothing is silently lost.** If two people edit a file before seeing each other's version, both versions stay, one as `name (conflict 1a2b3c).md`. A replaced or remotely deleted file moves to `.peer-kb/trash` inside the folder for 30 days.
- **Emptied folders are held.** If most files disappear at once, sync leaves the vault alone and says so. Run `peer-kb sync --allow-deletes` to remove them for everyone. To get them back, run `peer-kb sync --off`, then `peer-kb sync <folder>`.

`peer-kb background --off` stops the background sync and the automatic start. Run it before you uninstall peer-kb. `peer-kb background` turns both on again. The log is `sync.log` in your profile, `~/.peer-kb` by default.

To keep sync in a window instead, add `--foreground`. On Linux it always runs in the window, so let your service manager start `peer-kb sync --auto-update`. That command continues every folder on the profile.

The background sync and `peer-kb sync --auto-update` install new releases. They check GitHub at start and every six hours, stop the sync, update and start it again. If an update fails, the installed version keeps running and the next try follows an hour later. `peer-kb update` checks once, by hand. Both need the global npm installation from the quick start.

`--grow` lets a full vault raise its limit, which starts at 1 GiB. `peer-kb sync --off --vault <id>` stops sharing changes and keeps the files. Choose a folder outside iCloud Drive, OneDrive and Dropbox, because two sync tools on one folder undo each other's work.

## See who is online

`peer-kb status` lists your vaults, who is connected right now, when the others were last online and whether sync is running. The sync window prints a line when someone comes or goes and when files are still missing. In the peer-kb terminal, the header shows who is online, and `/people` lists everyone.

```text
Team notes · live
  ● ben-laptop · online
  ○ cleo-pc · last online 14:02
  53 files · /Users/ada/team-notes
  ✓ An encrypted copy of your files waits for people who are offline

Sync is running. Changes travel by themselves.
```

## Which servers are involved

peer-kb has no server of its own and needs no account. It uses the QVAC engine's public network. Computers find each other there and connect directly when their networks allow it. When they do not, for example on many mobile hotspots, an encrypted relay can carry the connection. Helper servers also store encrypted copies of each vault's records and files. They do not get the vault's key, so they cannot read them, but they can see that data exists and when it is transferred.

## Several vaults on one computer

The directory you run a command in decides which vault it uses, for you and for your agents.

| Where the command runs | Vault |
| --- | --- |
| In a shared folder | That folder's vault |
| In a directory or Git project that contains one shared folder | That folder's vault |
| In one that contains several | One of those, chosen with `--vault <id>` |
| Anywhere else | Your only vault, or the one you name with `--vault <id>` |

In the first three cases, a command for any other vault stops with `WRONG_VAULT`. That covers searching, reading, adding, inviting and approving. If the vault is unclear, the command stops with `CHOOSE_VAULT` and lists the candidates. Your home directory never counts as a project. `peer-kb vaults --json` shows the vault for the current directory as `here`.

`peer-kb use <id>` only chooses the vault that the peer-kb terminal opens outside these places.

This prevents mix-ups in peer-kb commands. Shared folders are still ordinary files, so an agent with access to your disk can open them directly. To rule that out, deny it access to the other folder in its own settings.

## See how files connect

`peer-kb graph` opens a map of the vault in your browser. Files with similar content sit close together, and a stronger line marks a link someone wrote, such as a Markdown link, a `[[wiki link]]` or a path in backticks. Select a file to see its closest neighbours and open it. The page is one local file that works offline. Run the command again after adding files. `--output map.html` saves it somewhere else.

## Search and verify a source

In Codex, send `$peer-kb List the files in my vault.` In Claude Code, send `/peer-kb List the files in my vault.` A citation includes the filename, source ID, chunk ID and page when available. [More skill examples](../site/how-it-works.html#agent)

```sh
peer-kb files --json
peer-kb search 'Which time zone does the incident guide use?' --wait 15 --json
peer-kb read SOURCE_ID --output ./original.md
```

Replace `SOURCE_ID` with the source ID from the search result.

QVAC Core extracts passages from Markdown, text PDFs and supported Office files. An accepted file without extractable text can still be opened as an original. Initial semantic search may download a roughly 278 MB embedding model. Run `peer-kb model fetch` to prepare it in advance. Once the model and passages are local, search works offline. Opening an uncached original needs a reachable peer with the missing bytes. [What syncs when you add a file](images/file-sync.svg)

## Scripts and unattended writes

Use `peer-kb serve` to keep a peer running between commands. `peer-kb sync` does this too. An open peer-kb terminal also serves the vault. To let agents add files to a chosen vault, run `peer-kb allow-add --vault <id>`. Revoke that local permission with `peer-kb allow-add --vault <id> --off`.

Preview a folder with `peer-kb add ./notes --preview --json`. Use its review token when saving. An agent must confirm a proposed capacity increase with you before passing `--grow-to`. For a single file, retries with the same filename, bytes and `--request-id` reuse the original receipt on that profile.

The CLI reads imports and writes exports with the calling process’s filesystem permissions. A process with read access to the profile can use local IPC to add to a vault where unattended writes are enabled. A process with write access to the profile can change that setting.

## Profiles and Workbench

The default profile is `~/.peer-kb`. Choose a different one with `--profile <directory>` or `PEER_KB_HOME`. Existing `~/.peek-kb` profiles can be reopened in place. If both directories exist, select one explicitly. Restart open terminals and `serve` processes after upgrading.

Existing QVAC Workbench projects appear as vaults. To pair another device with your own Workbench identity, run `peer-kb pair --profile <fresh-directory>` and enter the device invitation at its private prompt. [Workbench compatibility and offline checks](verification.md)

## Build and release

From a checkout, run `npm ci` and `npm test`. CI runs only these quick tests. Before a release, also run `npm run test:peers`, which uses real vaults and the search model. `npm pack` builds the CLI and site and produces the installable tarball. For a standalone site, run `node site/build.mjs --public-dir <output>`. Pushes to `main` publish it to GitHub Pages.

A GitHub release tagged `v<package version>` tests and attaches the package. Publishing that archive to npm also requires package ownership, a configured trusted publisher and the repository variable `PUBLISH_TO_NPM=true`. Downloaded model weights retain their own license terms. [Release workflow](https://github.com/ihor-v-d/peer-kb/blob/main/.github/workflows/release.yml)
