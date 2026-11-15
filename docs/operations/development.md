# Development

## First checkout

T3 Code uses [Vite+](https://viteplus.dev/guide/). Install its global `vp` command:

```sh
curl -fsSL https://vite.plus | bash
```

On Windows, in PowerShell:

```powershell
irm https://vite.plus/ps1 | iex
```

`vp` provides the Node version pinned in `package.json` (Node 26), so no separate Node install is
needed. From the repository root:

```sh
vp i
vp run dev
```

Open the pairing URL printed by the dev runner. The bare origin does not authenticate
a new browser.

Prefer a container? See [Dev container](../internals/devcontainer.md) for VS Code and Codespaces setup.

## Forge mirror (optional)

GitHub is the source of truth. [source.tanstack.com/@pingdotgg/t3code](https://source.tanstack.com/@pingdotgg/t3code)
is a two-way synced mirror built for many agents working at once. You never need it to contribute.

```sh
git remote set-url origin https://source.tanstack.com/@pingdotgg/t3code.git
git remote add github https://github.com/pingdotgg/t3code.git
src auth login --web && src auth setup-git
```

With `origin` on the mirror, use `src` (it takes `gh`'s commands and flags) and its `source` agent
skill for PRs, issues, reviews, and CI, and leave GitHub's API alone. Pull requests into `main`
merge on GitHub, so GitHub's required checks and reviews still apply. Numbers can differ between
the two forges; in text that reaches GitHub, use the GitHub number.

## Choosing a dev process

Use `vp run dev` for server and web, or `vp run dev:desktop` for the Electron client.
`dev:server` and `dev:web` start those processes separately.
See the [mobile README](../../apps/mobile/README.md) for native builds and Metro.

Flags go directly after the task name, for example `vp run dev --home-dir /tmp/t3code-dev`.
Add `--browser` to open a browser automatically.

To stop a worktree's dev stack when its thread settles, import the **Dev** action from
`t3.json` in Settings > Projects > Actions and start it through the action menu or its
keybinding. Its `stopOnSettle` option lets T3 stop the terminal and its child processes.
Running `vp run dev` through an agent's own shell tool does not attach it to this lifecycle.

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
only web through the [single-origin proxy](#sharing-and-remote-debugging).
Serialize heavy checks within the host's memory budget.

Use [test-t3-app](../../.agents/skills/test-t3-app/SKILL.md) for integrated web and
desktop verification, and [test-t3-mobile](../../.agents/skills/test-t3-mobile/SKILL.md)
for native mobile. Run [focused checks](#checks) and retain evidence per task.
Test iPhone keyboard and Home Screen behavior on the device, using the dev origin.

### State and ports

Linked worktrees default to their own `.t3fork/userdata`, even when `T3FORK_HOME` is set.
The main checkout defaults to `~/.t3fork/dev`. An explicit `--home-dir` wins in both cases.
The first start in a worktree seeds its empty database from a read-only copy of
`~/.t3fork/userdata/statev2.sqlite` if the source is at most 500 MiB. Larger sources warn
and dev starts with an empty database. `--no-seed` or `T3FORK_DEV_SEED=0` skips seeding.
To copy a larger source, run `vp run migrate-dev-db` with dev stopped. It may use
substantial disk space before pruning.
Never run a development server against either live `~/.t3/userdata` or `~/.t3fork/userdata`.
See [test data](../../AGENTS.md#test-data) for copying a consistent database snapshot.

Read ports from the `[dev-runner]` output. Worktrees derive stable preferences from their paths,
but occupied ports can shift them. `T3FORK_PORT_OFFSET` or `T3FORK_DEV_INSTANCE` can select a
different preference when needed.

### Replay provider

`vp run dev` registers `Replay (dev)`, a local ACP agent at
[dev-replay-agent.ts](../../apps/server/scripts/dev-replay-agent.ts). It plays recorded
ACP transcripts with simulated streaming, so the real adapter, orchestration, and UI run
without a paid model. Each scenario is a model, and each prompt plays the next recorded turn.
Bundled servers, including desktop dev, skip it because they have no agent script.
Dev servers add it back on start, so turn it off in Settings instead of removing it.
To add a scenario, point a `SCENARIOS` entry at a generic ACP replay fixture
(`registry_transcript.ndjson`) or a file in [dev-replay](../../apps/server/scripts/dev-replay).
The agent replays session updates, permission requests, and questions. It drops session setup
and vendor frames, so Grok and fx recordings lose their vendor-only behavior.

Fork builds use the existing nightly icon assets.

### Profiling dev startup

Run `vp run profile:startup` to capture the first 20 seconds of inherited Node processes under
`.t3fork/startup-profiles/<timestamp>`. Workers that execute the preload get separate profiles.
It starts the normal dev runner and accepts its flags.
Stop it with Ctrl+C after the capture. Set `T3FORK_STARTUP_PROFILE_DIR` to choose another output
directory. Profiling adds overhead, so compare readiness with an ordinary `vp run dev` run.

Open a `.cpuprofile` in Chrome DevTools' Performance panel for sampled function stacks and source
lines. Each `.modules.json` is a Chrome trace containing timed module resolution, loading,
synchronous subprocess calls, and startup measures. Per-file records include importer URLs,
source loading, preparation, recursive dependency linking, and top-level evaluation. Preparation
uses synchronous loader boundaries; linking includes dependencies, and CommonJS evaluation can
include nested `require` calls. Some ESM/CommonJS interop reports a combined stage. `.process.json` records the process, Node version, and capture window.
The server's nested Effect and SQL spans remain in `.t3fork/userdata/logs/server.trace.ndjson`.

The preload temporarily adds module-body timing markers and uses one automatic debugger pause
to instrument the live Node loader. The launcher adds `--no-node-snapshot` to inherited
`NODE_OPTIONS` because Node 26's snapshotted loader cannot accept that breakpoint. Include the
same flag when using the preload directly. This disables Node's built-in startup snapshot,
can change compilation-cache hits, and adds overhead.
Treat per-file captures as diagnostic runs; use uninstrumented runs for baseline startup latency.
The first entry module can compile before loader instrumentation is installed.

A fresh process still uses filesystem, Node compilation, provider, and Vite dependency caches.
Measure a missing Vite dependency cache separately from a restart with an existing database.
Neither the Vite ready message nor the HTTP listener proves that a browser has rendered the app.

### Sharing and remote debugging

`vp run dev --share` publishes the web port over the machine's tailnet and prints a pairing URL
for that origin. Give the tester the complete URL, including its token. The dev runner removes
its mapping on exit.

Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset. Vite proxies the backend through the browser's
origin so the same build works over localhost and remote connections.

Shared runs enable bundled dev to avoid a network round trip for each import level.
`T3FORK_BUNDLED_DEV=0` opts out when debugging bundler differences. These traps matter
when changing this setup:

- The web entry must dynamically import the app so React refresh initializes before application
  chunks. Static imports can work on first load and fail after a route split.
- Bundled dev rebuilds Tailwind through watched files. Its ordinary Vite hot-update hook expects
  a server/module graph that Rolldown does not provide.
- The app and its routes are lazy chunks, built on first request. A plugin pre-bundles the
  startup chain when the server starts. Renaming or moving a startup route or the app entry
  silently drops it from that list.
- Bundled dev and `--built` hand Rolldown its own watcher, which skips Vite's default
  `node_modules` ignore. Those files are pnpm-store hardlinks, so another worktree's install or
  removal rebuilds every long-running server and leaks memory. Keep `node_modules` excluded.

The workarounds live in the [web entry](../../apps/web/src/bootstrap.ts),
[Tailwind plugin](../../apps/web/vite/tailwind.ts), and
[startup warmup](../../apps/web/vite/warmBundledDev.ts).

`vp run dev --share --built` skips the Vite dev server. It runs `vp build --watch` for the web
app, and the backend serves `apps/web/dist` on the same tailnet URL and pairing flow. Use it when
someone tests over a slow link or only needs to use the app: loads are production size, and the
first load does not wait for dev bundling. There is no HMR. After an edit, wait for the
`built in` line (about 6 s), then reload. Until the first build exists, the URL shows a page that
reloads by itself. The license manifest is not generated in this mode. `--built` requires
`--share` and the `dev` mode.

#### Reusable dev credential

Use this only on a hostname where you trust every service. Browsers send cookies to all ports
on that hostname. Any service you visit there can receive the reusable admin credential,
including services unrelated to T3 Code. If you run untrusted services on that hostname, keep
normal per-environment pairing instead.

To use one browser profile across web dev worktrees on the same hostname, generate one fixed
value once:

```sh
openssl rand -hex 32
```

Put that value in the main checkout's gitignored `.env`:

```dotenv
T3FORK_DEV_AUTH_TOKEN=<the value generated above>
```

The `t3.json` Setup Worktree action links that file to each worktree's `.env`. The dev runner reads repository env files at startup. `.env.local` and inherited process
environment values override `.env`, so no per-worktree export is needed after setup.

For a manual worktree or launcher without that link, export the same fixed value instead:

```sh
export T3FORK_DEV_AUTH_TOKEN="<the value generated above>"
```

Do not generate a new value at startup. Start or restart `vp run dev --share` after configuration,
then open its printed startup pairing URL once per browser profile on that hostname. Later web dev
servers on the same hostname accept the shared cookie across ports. The cookie expires after 30
days. Reload an old tab if its URL now serves a replacement environment.

The token and startup pairing URLs are reusable administrative secrets. Never put them in a
commit, pull request, or public output. Every server still seeds its own auth database record at
startup and keeps its own SQLite data, signing key, and revocation state. Desktop and non-dev
servers ignore the value. See [environment authentication](../internals/environment-auth.md#reusable-dev-credential)
for the security model.

## Checks

`vp run check:changed` runs CI's fast checks for your branch's changes: format and lint of the
changed files, `knip:check` when code or a manifest changes, the generated GraphQL checks, typecheck
of the affected packages and their dependents, and the test files beside the changed files. It also
runs the checks that read other files: the agent context budget when the server is affected, and
React Compiler coverage for only the changed web and mobile files. It maps
files to packages with [ci-changes.cjs](../../.github/scripts/ci-changes.cjs), as CI does. It
compares against the closest merge base with any remote's `main`, so a fork whose `main` lags
upstream still compares against upstream, or with a ref you pass. CI still runs the full
test suites and the jobs the summary lists, so a local pass does not promise a green CI run.

The steps run side by side, as many at once as the machine allows: one per two cores and per 6 GiB
of available memory. On a large machine a run takes about as long as its slowest step, usually
knip's exports pass at about 10 s. Pass `--concurrency <n>` or set `CHECK_CHANGED_CONCURRENCY` to
change the limit (`1` runs the steps one by one). A step that runs past `--timeout <seconds>` or
`CHECK_CHANGED_TIMEOUT` (default 900) is killed with every process it started and reported as
`TIMEOUT`, not as a failing check. When the files are exactly those of the last passing run, it prints that
run's summary instead of running again. Any change to a file, the install, or a generated file runs
the checks again.

While you iterate, run single checks:

```sh
vp test run <files>
vp lint <files>
vp run --filter <package> typecheck
```

In `apps/web`, a test that renders React or touches the DOM is named `*.browser.test.{ts,tsx}`
and runs in headless Chromium with the React Compiler on, like the app. There is no jsdom; other
`*.test.ts` files run in Node.

TypeScript workspaces typecheck with `effect-tsgo tsrs --noEmit` from `@effect/tsgo`: the
[tsrs](https://github.com/oxc-project/tsrs) checker with Effect diagnostics, quick fixes, and
refactors built in. Only `apps/marketing` installs `typescript`, for Astro. VS Code's TypeScript 7
extension starts the same checker through `.vscode/tsdk/tsgo` (`js/ts.tsdk.path`), a POSIX
script, so on Windows open the workspace through WSL.

Use `vp run lint:mobile` for native mobile changes. CI owns the full suite; see
[ci.yml](../../.github/workflows/ci.yml) for its current jobs.
The [manual Windows lane](../../.github/workflows/windows-tests.yml) is available for focused
Windows investigation while that suite is not a required gate.

### Unused code

`vp run knip:check` checks unused files and dependencies across the repo and, at the same time,
unused runtime exports in `apps/server`, `apps/desktop`, `apps/web`, and every internal package under
`packages/`. CI enforces both checks.
Exported types and Effect schemas are allowed without consumers. The schema preprocessor
recognizes schema types, including aliases and schema classes; functions that create or decode
schemas remain checked. Canonical Effect service construction APIs stay exported with an explicit
`@public` annotation, which Knip recognizes. Completely unused files remain checked too.
Named exports in web UI component modules are kept as complete component sets. Knip ignores
unused exports in `apps/web/src/components/ui/*.tsx`, while still reporting an entire unused file.
Use `vp run knip --workspace apps/web` to audit one workspace, including exports,
or `vp run knip:production --workspace apps/web` to find code kept alive only by tests.
The full export audit still has findings and is not a repo-wide CI gate. Extend the
export check's workspace selectors as more workspaces become clean. Review callers before
deleting code; production mode can also report development scripts and test fixtures.
Runtime-discovered entrypoints and dependency exceptions belong in [knip.jsonc](../../knip.jsonc).

## Desktop artifacts

Local artifact builds write to `release/`. macOS builds are ad-hoc signed by
default; Linux and Windows builds are unsigned:

```sh
vp run dist:desktop:dmg
vp run dist:desktop:linux
vp run dist:desktop:win
```

`dist:desktop:linux` targets x64. For a native Linux ARM64 build, run:

```sh
vp run dist:desktop:artifact --platform linux --target AppImage --arch arm64
```

DMGs default to the host architecture. Use `--arch` to choose another target and `--keep-stage`
to retain packaging files for inspection. Run `vp run dist:desktop:artifact --help` for other
options.

For reliable Local Network permission tracking across macOS rebuilds, use an
Apple-issued signing identity with `--signed`. Ad-hoc signatures do not provide a
stable identity across builds. See [Apple's local network privacy guidance](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy#Build-time-considerations).

### Prepared server bytecode

Native macOS and Windows desktop artifact builds, and native Linux x64 and ARM64 builds, generate server
bytecode with the packaged Electron executable, after ASAR creation and before signing. Generation imports the CLI and server
module declarations without launching server services; worker-only modules compile normally.
AppImage backends use temporary links for each mount and remove them on normal exit. Later launches
reclaim abandoned cache directories whose links point to gone mounts; AppImage main-process caching
stays disabled. macOS x64 builds on ARM64 hosts run the packaged x64 Electron
under Rosetta to generate the cache. Other cross-platform and cross-architecture builds skip
generation explicitly. CLI, SEA and WSL runtimes keep their existing behavior.

Electron's Node 24 cache has no read-only option and includes the producer UID in its directory
name. The backend links individual prepared files into its writable cache with keys for the
installed module paths. Node replaces files atomically, so regeneration cannot write through those
links into signed resources. Windows uses hard links and falls back to normal caching when volumes
differ or resource permissions prevent linking. Protected installations therefore may not reuse
prepared bytecode. No cache bytes are copied during startup.

The key calculation follows Node's internal portable ESM format. Generation checks that the
packaged engine produced the expected CLI and server entries and fails the build if that format changes.
The manifest also checks Electron, Node, OS, architecture and V8's flags-sensitive version tag.
Missing or rejected entries compile from the shipped JavaScript. Prepared backends skip the
explicit startup flush; Node can persist missing entries on normal exit. The writable fallback
keeps the explicit flush needed when Windows force-kills the backend.

### Linux AppImage prerequisites

Build on Linux because the browser-secret helper links against the host's libsecret. Install
C/C++ build tools, libsecret development headers, pkg-config, and ImageMagick.
Bytecode preparation also runs packaged Electron and requires GTK, NSS, ALSA, and GBM runtime libraries.
Install Rust 1.95 or newer through [rustup](https://rust-lang.org/install), using the stable
toolchain as release CI does.

Ubuntu 24.04 and Debian 13:

```sh
sudo apt-get update
sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1
```

On Ubuntu 22.04 and Debian 12, use `libgtk-3-0` and `libasound2` instead of the `t64` packages.

Fedora:

```sh
sudo dnf install gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm
```

Arch Linux:

```sh
sudo pacman -S base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

The C toolchain, pkg-config, and libsecret headers are also needed for Linux desktop development.

### macOS DMG prerequisites

Install the Xcode Command Line Tools with `xcode-select --install` and install Rust.
For a cross-architecture or universal build, add the requested Rust targets:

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

Install Rust, Python 3, and Visual Studio Build Tools with **Desktop development with C++**.
Include the Windows SDK and the MSVC build tools and Spectre-mitigated libraries for the target
architecture. Add its Rust target:

```powershell
rustup target add x86_64-pc-windows-msvc
# For an ARM64 installer:
rustup target add aarch64-pc-windows-msvc
```

NSIS is downloaded by electron-builder. WSL support additionally needs the Linux CLI archive
passed as `--wsl-runtime`; see the
[release runbook](./release.md#windows-payload-topology-and-update-validation).

### Signing and passkeys

Add `--signed` after configuring the platform credentials in the
[release runbook](./release.md). macOS passkeys need a signed, provisioned app; follow the
[Connect setup](./connect-setup.md#desktop-passkeys) for local signing and renderer HMR.
