# Development

## First checkout

Install [Vite+](https://viteplus.dev/guide/) (`vp` provides the pinned Node version from `package.json`):

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

On Windows, clone with long paths enabled so `.repos/` checks out cleanly:

```powershell
git clone -c core.longpaths=true https://github.com/pingdotgg/t3code.git
```

From the repository root:

```sh
vp i
vp run dev
```

Open the pairing URL printed by the dev runner (the bare origin does not authenticate a new browser). Prefer a container? See [Dev container](./01_devcontainer.md).

## Forge mirror (optional)

GitHub is the source of truth; [source.tanstack.com/@pingdotgg/t3code](https://source.tanstack.com/@pingdotgg/t3code) is a two-way mirror for parallel agent work:

```sh
git remote set-url origin https://source.tanstack.com/@pingdotgg/t3code.git
git remote add github https://github.com/pingdotgg/t3code.git
src auth login --web && src auth setup-git
```

With `origin` on the mirror, use `src` instead of `gh`. PRs into `main` still merge on GitHub, and numbers can differ between forges—use the GitHub number in text that reaches GitHub.

## Running dev servers

- `vp run dev` (server + web), `vp run dev:desktop` (Electron), `vp run dev:server`, `vp run dev:web`. See [apps/mobile/README.md](../../apps/mobile/README.md) for mobile.
- To hot reload a trusted worktree in the desktop app you already have open, run `vp run dev:web` in that worktree and paste its **Local** URL into **View → Use Custom Frontend…**. This starts only Vite. The checkout needs the desktop frontend plugin in its Vite config and a compatible desktop bridge and server API. See [custom frontends](../user/custom-frontends.md) for T3 Connect configuration, LAN and Tailscale setup, verification, and recovery.
- Pass flags directly after the task name (e.g. `vp run dev --home-dir /tmp/t3code-dev`, `--browser`).
- **State and ports:** Linked worktrees default to `<worktree>/.t3fork/userdata` (outranking `T3FORK_HOME`) and seed on first start from a read-only snapshot of `~/.t3fork/userdata/statev2.sqlite` when it is at most 500 MiB (`--no-seed` or `T3FORK_DEV_SEED=0` skips; `vp run migrate-dev-db` refreshes manually). Plain clones and the main checkout default to `~/.t3fork/dev`. Never point a dev server at `~/.t3fork/userdata`. Read actual ports from `[dev-runner]` output (`T3FORK_PORT_OFFSET` / `T3FORK_DEV_INSTANCE` override).
- **Resource monitor:** First start builds `native/resource-monitor` via Cargo when missing; without Rust, dev starts without process telemetry.
- **Sharing:** `vp run dev --share` exposes the web port over Tailscale and prints a pairing URL. Add `--built` to serve `apps/web/dist` via `vp build --watch` (no HMR, faster over slow links). Never set `VITE_HTTP_URL` or `VITE_WS_URL` in dev—Vite proxies `/api` and `/ws` single-origin.
- **Startup profiling:** `vp run profile:startup` captures the first 20 s of Node processes under `.t3fork/startup-profiles/<timestamp>`.

### Remote container development

Read optional `.local/AGENTS.md` for the reusable setup commands and machine paths.
Reuse compatible tooling and the existing stack when continuing a task. One shared
local toolbox mounts selected checkouts at their real paths; run formatters,
generators, and other source-changing tools there. Keep dependencies and outputs
per checkout, and share package download caches. Install from the frozen lockfile
only when dependency inputs change. Include `@t3tools/scripts` for the dev runner
and `@t3tools/oxlint-plugin-t3code` for linting.

For remote execution, sync source one way into the task's mirror. Mount it
read-only, with separate writable dependencies, generated outputs, caches, and
application state. Exclude Git metadata, credentials, dependencies, and outputs
from transfers; never copy remote source edits back. Source sync triggers the
backend watcher and web reloads. Dependency, environment, and image changes need
the documented install or restart step.

Claim new namespaces with atomic directory creation. Give independent stacks
separate images, source directories, data, and networks; create worktrees only
when requested. Reserve published host ports in stack configuration, including
stopped stacks, and check live resources and routes. Serialize port selection;
on collision, update the configuration and URLs and retry at most twice. Publish
only web through the [single-origin proxy](#running-dev-servers).
Serialize heavy checks within the host's memory budget.

Use [test-t3-app](../../.agents/skills/test-t3-app/SKILL.md) for integrated web and
desktop verification, and [test-t3-mobile](../../.agents/skills/test-t3-mobile/SKILL.md)
for native mobile. Run [focused checks](#checks) and retain evidence per task.
Test iPhone keyboard and Home Screen behavior on the device, using the dev origin.

### Measure history reads locally

Set `T3CODE_DEBUG_HISTORY_READS=1` in the **server process** environment and restart that server. For a managed service, put the line in `service.env` under its T3 home. Only the exact value `1` enables the probe. Unset it and restart to stop. Existing files remain on disk.

Each minute and on clean shutdown, the server appends one aggregate to `debug/history-reads.ndjson` next to the database, with up to three numbered backups at 4 MiB per file. The probe has no upload path. It keeps source thread IDs in memory for a batched read-only lookup. It writes no IDs, titles, search terms, commands, tool names or content.

- `requests` counts calls by route. `open` counts accepted client open signals and skips receipt replays and plain read marks. Windows, snapshots, history and work pages can load automatically.
- `groups` counts rows by route, item kind, source thread (root, fork or subagent), item age and thread inactivity. Both ages use last update time. Inherited rows count against their source. Tasks delegated from a linked environment count as subagents. If the thread changed after the first read in a group, inactivity is unknown.
- `outputs` counts command and tool rows with output present on detail requests, completed command subscriptions and exports. Completed command subscriptions include guest reads and count the text returned. Results can be clipped. Keep exports separate. Agent rows count after response limits, task result lookups count internal reads, and handoffs count selected rows before delivery.
- Check `droppedRows`, `lostIntervals`, missing time ranges and unknown groups before using a low count. The probe limits each batch to 4,096 distinct counter keys. It cannot see local cache hits, prove a person read an output, or establish that deletion is safe.

### Replay provider

`vp run dev` registers `Replay (dev)` ([dev-replay-agent.ts](../../apps/server/scripts/dev-replay-agent.ts)), a local ACP agent that streams recorded transcripts without calling a paid model. Add scenarios under `SCENARIOS` pointing at a generic ACP fixture (`registry_transcript.ndjson`) or a file in `apps/server/scripts/dev-replay`.

Subagents and background shells only exist on ACP v2. To see them, add another local ACP agent in Settings → Providers with command `node` and arguments `apps/server/scripts/dev-replay-agent.ts --acp-v2` (absolute path), then pick its `Subagents` or `Background shell` model.

### Reusable dev credential

Only use this on a hostname where you trust every service (browsers share cookies across ports on the same hostname). Generate one secret once and put it in the main checkout's gitignored `.env` (which `t3.json` links into worktrees):

```sh
openssl rand -hex 32
# Add to .env: T3FORK_DEV_AUTH_TOKEN=<value>
```

Restart `vp run dev --share` and open its printed pairing URL once per browser profile. Never commit or publish the token or startup URLs. Desktop and non-dev servers ignore it; see [environment auth](../internals/04_environment-auth.md#reusable-dev-credential).

## Checks

- `vp run check:changed` — CI's fast checks for your branch (format, lint, knip, i18n catalogs, lint and type check of the affected packages, nearby tests, and React Compiler coverage).
- Focused iteration: `vp test run <files>`, `vp run check <paths>`, `vp run knip:check`, `vp run lint:mobile`.
- `apps/web` uses real Chromium (`*.browser.test.{ts,tsx}`) for DOM/React tests (no jsdom) and Node for `*.test.ts`.
- `vp run check` is the one static check: format, lint, type errors and the Effect rules in Oxlint's type-aware pass, plus `astro check` for `apps/marketing`. Pass paths to check part of the workspace. It runs `effect-tsgo vp check`, the Effect build of Oxlint; stock `vp lint` and `vp check` reject the config's `effecttsgo` plugin. On Windows, open the workspace through WSL for VS Code's `.vscode/tsdk/tsgo`.

## Desktop artifacts

Unsigned local builds write to `release/`:

```sh
vp run dist:desktop:dmg
vp run dist:desktop:linux
vp run dist:desktop:win
# Linux ARM64: vp run dist:desktop:artifact --platform linux --target AppImage --arch arm64
```

Run `vp run dist:desktop:artifact --help` for `--arch`, `--signed`, and `--keep-stage`.

### Linux AppImage prerequisites

Build on Linux (the browser-secret helper links against `libsecret`). Install Rust stable (`rustup`), C/C++ build tools, `libsecret` dev headers, `pkg-config`, ImageMagick, and Electron runtime libs (`gtk3`, `nss`, `alsa`, `gbm`):

```sh
# Ubuntu 24.04 / Debian 13 (on 22.04/Debian 12 use libgtk-3-0 and libasound2)
sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1

# Fedora
sudo dnf install gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm

# Arch
sudo pacman -S base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

### macOS DMG prerequisites

Install Xcode Command Line Tools (`xcode-select --install`) and Rust. For cross-arch/universal builds:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

### Isolated local macOS app builds

Use the sandbox wrapper to build a local `.app` with host Node, `vp`, Rust, and
Xcode tools while keeping dependency installation and compilation in a source
copy. Put compatible tools on `PATH`, then run from the checkout:

```sh
scripts/sandboxed-desktop-build.sh --worktree "$PWD" --check
scripts/sandboxed-desktop-build.sh --worktree "$PWD" --arch arm64
```

`--check` tests allowed writes and denied access from subprocesses before any
dependency install. It also works before Node, `vp`, and Rust are installed.
`--print-paths` reports discovery without installing tools or creating build
files. `--print-source-files` emits the NUL-delimited copy manifest without
allocating build files, so its scope can be inspected before a build. The
selected source must belong to the wrapper's repository. Shared Git metadata
locates the original checkout, whose `.local/scratch/macos-build/cache` and
`tools` directories are reused directly. Each source checkout keeps its own
build copies, installed dependencies, temporary homes, and output directories.
Machine-specific tool paths belong in the original checkout's
`.local/AGENTS.md`.

The build repeats the isolation checks, installs desktop, server, and build-tool
workspace dependencies with the frozen lockfile, and writes the app under
`release/sandboxed-macos/<run>/`. Existing output directories are rejected
rather than merged with stale bundle files.

The copy selects tracked files and unignored local edits only within
`scripts/sandbox/desktop-build.inputs`. That allowlist covers desktop, server,
web, their workspace dependencies, and the build's scripts, configuration,
patches, native inputs, notices, and branding assets. Update it when adding a
build input; do not widen copying to the whole repository to resolve a missing
file. Custom commands also run against this limited source copy.

Git metadata, `.env` files, user state, existing dependencies, and build output
remain excluded. The wrapper passes the original commit as build metadata and
starts children with an explicit environment. Custom root `.env` configuration
is not included.

Children can write their own run directory, the shared cache, and the current
output directory. Shared bootstrap files and run parents stay read-only, and
bootstrap rejects symlinked parent directories. Log files are opened inside the
sandbox so child-created links cannot redirect host writes outside it.

Build copies, private homes, temporary files, package caches, and logs stay
under `.local/scratch/macos-build/`. Outside-access probe fixtures stay under
`.local/scratch/macos-build-probes/`. Before building, check free disk space,
measure existing task artifacts, and validate tool paths and required cached
artifacts before allocating a source copy. Shared download caches do not prevent
source copies, installed dependencies, and packaging stages from consuming disk.

Include task-owned failed build directories, packaging stages, partial outputs,
probe fixtures, and temporary aliases in the plan's disposable cleanup scope.
After a failed attempt, retain compact failure logs and remove those disposable
artifacts before retrying. Do not accumulate failed stages for the same work.
Reuse valid prepared dependencies and compiled output where safe; a packaging
retry should not recreate the whole build. Preserve shared caches and unrelated
work. If cleanup is not already authorized, obtain approval for the exact paths
before cleanup or another attempt. Recheck available space after cleanup.

After a successful installation and verification, report retained artifact sizes
and obtain approval to remove completed build artifacts. Identify the logs and
any rollback bundle to retain. Packaging uses a private OS-temp alias pointing
to the local temporary directory because ASAR globs skip hidden path components.
Each run's `temp-alias` file records the alias directory to remove with that
run. Installed tools and Rust toolchains are readable but not writable. Builds
are offline by default. Missing pinned artifacts require approval before
populating the shared cache; `--allow-downloads` enables network access and
online installation when those downloads are approved. Cached Electron headers
for the selected version are required before installation.

To run a focused check in the same environment after dependency installation:

```sh
scripts/sandboxed-desktop-build.sh --worktree "$PWD" -- \
  vp exec --filter @t3tools/scripts -- \
  vp test run --config ../vite.config.ts build-desktop-artifact.test.ts
```

This workflow uses macOS's deprecated `sandbox-exec` facility. The wrapper fails
if its isolation checks fail. It builds an app without launching it or accessing
the live T3 home. Signed distribution and DMG packaging use the normal release
workflow.

### Windows installer prerequisites

Install Rust, Python 3, and Visual Studio Build Tools (**Desktop development with C++**, Windows SDK, MSVC build tools, Spectre-mitigated libraries), then add the Rust target:

```powershell
rustup target add x86_64-pc-windows-msvc   # or aarch64-pc-windows-msvc
```

WSL support also requires passing the Linux CLI archive via `--wsl-runtime`; see [release runbook](./03_release.md#windows-payload-topology-and-update-validation). For signing and macOS passkeys, see [release](./03_release.md) and [Connect setup](./02_connect-setup.md#desktop-passkeys).
