<p align="center"><img src="assets/orca-logo.gif" width="160" alt="Pixel-art orca swimming in front of the moon"></p>

# Orca Discord Presence

<p align="center">
  <img src="assets/status/working.gif" width="120" alt="Working: pixel-art orca animation">
  <img src="assets/status/thinking.gif" width="120" alt="Thinking: pixel-art orca animation">
  <img src="assets/status/waiting.gif" width="120" alt="Your turn: pixel-art orca animation">
  <img src="assets/status/idle.gif" width="120" alt="Idle: pixel-art orca animation">
  <img src="assets/status/ultracode.gif" width="120" alt="Ultracode: pixel-art orca animation">
  <img src="assets/status/persistent.gif" width="120" alt="Persistent: pixel-art orca animation">
</p>
<p align="center">
  <img src="assets/icons/working.gif" width="40" alt="Working badge">
  <img src="assets/icons/thinking.gif" width="40" alt="Thinking badge">
  <img src="assets/icons/waiting.gif" width="40" alt="Your turn badge">
  <img src="assets/icons/idle.gif" width="40" alt="Idle badge">
  <img src="assets/icons/ultracode.gif" width="40" alt="Ultracode badge">
  <img src="assets/icons/persistent.gif" width="40" alt="Persistent badge">
</p>
<p align="center"><b>Working</b> · <b>Thinking</b> · <b>Your turn</b> · <b>Idle</b> · <b>Ultracode</b> · <b>Persistent</b></p>

Keeps [Orca](https://github.com/stablyai/orca) visible on your Discord profile, with workspace and agent details when an agent is open. Without a workspace or agent, Playing Orca and its elapsed timer stay visible.

The plugin is TypeScript bundled to JavaScript. It runs in Orca's built-in Node.js worker on Windows, macOS, and Linux and starts with Orca. You need no separate app, no Node.js install, and no terminal command.

## Preview

This is an illustration, not a capture from a live session. Real cards vary with your Discord version and theme.

![Illustration of the Discord card: the working orca scene with a green code badge, Claude, 3 agents, Working, the folder, a timer, and a View Repository button](docs/images/status-card.png)

## Install

You need the Discord desktop app running and logged in. Discord in a browser cannot connect to the plugin.

| Feature | Required Orca application version |
| --- | --- |
| Rich Presence, pause and Incognito | 1.4.250 or newer |
| Update from the plugin page | 1.4.253 or newer |

These are versions of the **Orca application**. The **Discord Presence plugin** has its own version, currently **v0.6.3**.

1. Open Settings > Plugins in Orca and turn on plugins if needed.
2. Click Add Plugin and choose a Git source.
3. Enter `https://github.com/meryzennn/orca-discord-rpc.git#v0.6.3`. The [tags page](https://github.com/meryzennn/orca-discord-rpc/tags) lists newer versions.
4. Check that Orca resolves the tag you entered.
5. Read Orca's worker access prompt, approve it, and enable the plugin.

The worker asks for `workspace:read`, `agent:read`, and `settings:own`. It reads workspace information and local agent session files, then sends presence updates to Discord.

Orca installs the commit resolved from your chosen tag or branch. Use the [update command](#updates) to fetch a newer version; restarting RPC does not fetch code. `#main` follows development commits, which can change what Discord shows.

Run one presence provider at a time. Before you install, stop any older one: the headless daemon, a development plugin, or the Windows exe (see [Migrating from the Windows exe](#migrating-from-the-windows-exe)).

## Use

With RPC enabled, Orca stays visible on Discord while the app is open. Without an active workspace or an open agent, the card shows Playing Orca and the continuing elapsed timer, with no project, model, custom artwork or button. Discord may still show its normal application icon. Open an agent to show its details. Presence shows the global count of open agents, their workspaces, and the [status](#status-animations) of the selected agent. Presence follows workspace, agent and model changes, polling every 15 seconds by default.

The same start timestamp is sent in every view, so leaving a workspace or closing the last agent does not reset playtime. Pausing RPC or closing Orca ends that session. Updating or restarting the plugin starts a new session.

The bottom status bar contains **RPC** and **Incognito**. The [update command](#updates) is on the plugin page.

| Control | What it does |
| --- | --- |
| `RPC` | Presence is connected. Click to pause. |
| `RPC paused` | Click to resume. |
| `RPC waiting` | Discord is unavailable or the last update failed. Hover for the reason. |
| `Incognito On` / `Incognito Off` | Click to change privacy without opening Settings. |

Incognito shows `Working on Orca` on line 1 and moves the agent to line 2. It hides your folder, the workspace count and the repository button. Your agent and model stay visible. If you change Incognito while paused, presence stays paused and the new setting applies when you resume.

Privacy changes do not reload the plugin or restart the Playing timer. Closing Orca or disabling the plugin stops the worker and presence.

## How it works

The plugin runs inside Orca's worker. Every poll (and every `workspace.changed` or `agent.status.changed` event) it reads your active workspace and builds a Discord activity. It sends an update when the state changes or Discord reconnects. A valid reading without an active workspace or agent still produces a bare Playing Orca activity.

```mermaid
flowchart LR
  subgraph ORCA["Orca (your machine)"]
    EV["Events<br/>workspace.changed<br/>agent.status.changed"]
    CLI["orca worktree ps --json"]
    LOGS["Agent session logs<br/>model, effort, tokens,<br/>prompts, mode"]
    GIT["git remote of the workspace"]
  end

  subgraph PLUGIN["Plugin worker"]
    SESSION["Session<br/>poll every 15 s + event refresh"]
    STATE["Pick the active workspace<br/>or keep an empty state"]
    COUNTS["Count open agents<br/>and their workspaces"]
    MODEL["Model resolver<br/>reads logs only for an open agent"]
    PRIV{"Incognito on?"}
    HIDE["Line 1 becomes Working on Orca<br/>folder, branch and repository button hidden"]
    DEDUP{"State changed<br/>or Discord reconnected?"}
    BUILD["Build rich details or bare Playing Orca<br/>text and status art from presence-format.json<br/>names from agents.json"]
  end

  DISCORD["Discord desktop app<br/>local IPC socket"]
  PROFILE(["Your Discord profile"])

  EV --> SESSION
  SESSION --> CLI --> STATE
  CLI --> COUNTS
  STATE --> MODEL
  LOGS --> MODEL
  GIT --> STATE
  MODEL --> PRIV
  STATE --> PRIV
  PRIV -- yes --> HIDE --> DEDUP
  PRIV -- no --> DEDUP
  COUNTS --> DEDUP
  DEDUP -- no --> SKIP["Do nothing"]
  DEDUP -- yes --> BUILD --> DISCORD --> PROFILE
```

The status bar item follows a small state machine:

```mermaid
stateDiagram-v2
  [*] --> Waiting: plugin starts
  Waiting --> Connected: Discord accepts an update
  Connected --> Waiting: Discord closes or an update fails
  Connected --> Paused: click RPC
  Waiting --> Paused: click RPC
  Paused --> Waiting: click RPC again
  Connected: RPC
  Waiting: RPC waiting
  Paused: RPC paused
```

Presence updates use the local connection to Discord. Running the update command from the plugin page asks Orca's updater and Git to contact the plugin's source repository; the plugin does not download or replace its own files.

## Updates

Requires **Orca application 1.4.253 or newer** and a Git installation of the plugin.

1. Open **Settings > Plugins > Discord Rich Presence**.
2. Find **Discord RPC: Update installed plugin** and click **Run** beside it.
3. Read **Logs** on the same page for the result.
4. After an installed update, check the plugin version shown on that page. The worker can restart before its final log is written.

The same command is available from the command palette.

When the installed version is current, running the command logs `RPC is up to date` and leaves presence and its timer running. You can use this to test the update command without installing another version. An actual installation restarts the worker and starts a new elapsed session.

For older versions without the update command, add `https://github.com/meryzennn/orca-discord-rpc.git#v0.6.3` through **Settings > Plugins > Add Plugin** once. You do not need to uninstall the same Git plugin first. Review the update command when Orca asks.

The command updates the published Git installation, `meryzennn.discord-presence`. A version-tag installation follows the newest version tag; a branch installation follows its newest commit; a commit pin stays pinned. Development folders keep their own source, so remove or disable a development copy before using the Git installation.

Updates with the same access keep their approval. Updates requesting new access wait for review in **Settings > Plugins**, while the current version keeps running. The command never approves extra access for you.

Checks happen when you click Run. This plugin does not poll for updates or install them in the background. Orca's automatic update policy applies to pinned catalog releases, which this direct Git installation does not use.

## Migrating from the Windows exe

`OrcaPresence.exe` (v0.1.9 and earlier) does not move to the plugin on its own, and it gets no further updates. To switch:

1. Quit it from the tray icon.
2. In its folder, run `OrcaPresence.exe autostart disable` to remove the Windows startup entry.
3. Delete the folder.
4. Install the plugin (see [Install](#install)).

Two providers at once make your presence flip between two states, so run only one.

Your `config.json` carries over: the plugin reads the same file, so `clientId`, `pollMs`, and `useUploadedArt` keep working. Environment overrides set with `setx ORCA_DISCORD_*` stop working, because Orca scrubs them from plugin workers. Move them into `config.json`. The plugin copies your old Incognito choice once, and only when Orca has no saved Incognito value.

## What Discord shows

With one active agent, the two lines look like this:

```text
Codex · 3 agents · Working
📁 your-project · 2 workspaces
```

Hover over the big image for the session's totals, such as `This session: 11 prompts · 1.4M tokens`, and over the small icon for the model and effort.

The name, folder, icon model and repository follow your selected workspace. The counts cover all workspaces Orca reports, including the selected one. An agent counts while its pane is open; idle and working agents both count towards the total. A workspace counts once when it has at least one agent open. The status after the agent count is that of the selected workspace's agent.

The display uses 1 agent and 1 workspace for singular counts. The old +N suffix is gone. Within the selected workspace, the existing activity-based selection chooses the featured agent. The model comes from that agent type's saved session metadata for the same workspace. Incognito puts Working on Orca on line 1, keeps the agent count, and hides the folder, the workspace count and the repository button.

| Field | Normal mode | Incognito |
| --- | --- | --- |
| Line 1 | Featured agent name, agent count, and [status](#status-animations) | `Working on Orca` |
| Line 2 | `📁`, the active workspace name, and workspace count | Featured agent name, agent count, and status |
| Large icon | Animated orca scene for the status | Same |
| Small icon | Animated badge for the status | Same |
| Large icon tooltip | [Prompts and tokens](#prompts-tokens-and-effort) of the featured agent's session, when known; otherwise Orca | Same |
| Small icon tooltip | Current model and effort, such as `Claude Opus 5.6 · high`, when detected; otherwise the agent name | Same |
| Repository button | Workspace's Git `origin`, when valid | Hidden |
| Timer | Current session duration | Same |

### Status animations

| Status | When |
| --- | --- |
| Working | The agent has used a tool in the current turn. |
| Thinking | The agent is working and has not used a tool yet in this turn. |
| Your turn | The agent asks for permission or input, or it finished less than 2 minutes ago. |
| Idle | The agent finished 2 minutes ago or more. |
| Ultracode | Claude Code is working with [Ultracode](https://code.claude.com/docs/en/workflows) on. |
| Ultra | Codex is working at `ultra` effort. It uses the Ultracode animation. |
| Persistent | Codex is working in persistent mode (`/persistent`). |

The first four come from the state and tool that Orca reports in the same form for every agent. An agent that reports no tools to Orca stays on Thinking while it works. Orca does not report the last three, so the plugin reads them from the agent's own session log, like the model. Your turn changes to Idle on the next poll after 2 minutes.

The GIFs are in [assets](assets), with editable Aseprite files in [assets/source](assets/source). Discord loads them from this repository on GitHub.

### Prompts, tokens and effort

`This session: 11 prompts · 1.4M tokens` is how many prompts you sent in the featured agent's current session and what it has used so far (`k` is thousand, `M` is million). It adds up input, output and cache writes. Cache reads are left out, because they repeat the whole conversation on every request, so agents that show a total with cache reads report a higher number. Subagents with their own log are not included. A new session starts from zero. Prompts leave out slash commands, automatic messages, and messages you queue while Claude Code is busy. To hide the token count, set `showTokens` to `false` in [config.json](#settings).

Orca reports no model, effort, tokens or prompts, so the plugin reads them from the agent's own session log:

| Agent | Model | Effort | Prompts and tokens |
| --- | --- | --- | --- |
| Claude Code | Yes | `low` to `max` | Yes |
| Codex | Yes | `minimal` to `ultra`, `persistent` | Yes |
| Oh My Pi | Yes | `minimal` to `max`, `auto` | Yes |
| Pi | Yes | `minimal` to `max` | Yes |
| Antigravity | Yes | In the model name, such as `Gemini 3.8 Flash (High)` | Yes |
| Other agents | No | No | No |

Effort levels are the ones each agent offers in Orca 1.4.323. `off`, `none` and `default` are not shown.

### Agents and models

An agent registry supplies names and model lookup. It has an entry for every agent in Orca 1.4.323's catalog, plus any `agents` entries you add. An agent without an entry still works (see [Adding a new agent](#adding-a-new-agent)).

Model lookup supports Codex, Claude Code, Oh My Pi, Pi, and Antigravity. The plugin reads their saved session metadata for the workspace. OMP, Pi and Antigravity record model changes apart from replies, so the plugin picks up a change on the next poll. Auxiliary usage, such as a judge model, does not replace the conversation model. When the plugin cannot read a model, the tooltip shows the agent name.

To show your own image for an agent in place of the status animation, set its `imageUrl` (see [Adding a new agent](#adding-a-new-agent)).

## Settings

Orca stores pause/resume and Incognito in the plugin's settings, and the status bar controls and Settings stay in sync. At first startup the plugin copies an old `config.json` Incognito value only when Orca has no saved value.

For a custom Discord application, a different polling interval, or uploaded artwork, edit `config.json`:

| OS | File |
| --- | --- |
| Windows | `%LOCALAPPDATA%\orca-discord-rpc\config.json` |
| macOS | `~/Library/Application Support/orca-discord-rpc/config.json` |
| Linux | `~/.config/orca-discord-rpc/config.json` |

For example:

```json
{
  "pollMs": 15000,
  "useUploadedArt": false,
  "showTokens": true
}
```

- `clientId`: your own Discord application's id, as a string. Without it the plugin uses the built-in application.
- `pollMs`: at least 5000. A smaller or invalid value falls back to 15000.
- `useUploadedArt`: set to `true` only after you upload the `orca`, `git-branch`, and agent assets to your Discord application. Uploaded assets are static, so this turns the status animations off for agents that have one. The keys are the `asset` values in [config/agents.json](config/agents.json).
- `showTokens`: set to `false` to hide the token count.
- `agents`: names an agent, gives it artwork, or chooses its model lookup. See [Adding a new agent](#adding-a-new-agent).

Reload the plugin after you edit the file. Incognito changes from the status bar need no reload.

Orca scrubs shell environment overrides from workers, so configure the plugin in the file, not through `ORCA_DISCORD_*`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, or `PI_CODING_AGENT_DIR`. That includes `setx ORCA_DISCORD_CLIENT_ID` values from the old Windows app.

## Adding a new agent

Orca reports every agent by id. A new id needs no code change and no rebuild. The plugin shows a name made from the id (`new-agent` becomes `New Agent`), the status animations, and the agent name as the icon tooltip. It logs the unknown id once, in the plugin's logs in Settings (the headless daemon writes `daemon.log`).

To set a name, icon, or model lookup, add an entry under `agents` in `config.json`. Every field is optional and merges over the built-in entry with the same id:

```json
{
  "agents": {
    "new-agent": {
      "name": "New Agent",
      "imageUrl": "https://example.com/new-agent.png",
      "asset": "newagent",
      "modelResolver": "codex"
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `name` | Leading name shown on line 1, and in the tooltip when no model is known. |
| `imageUrl` | A public `https` image that Discord can fetch. It replaces the status badge in the plugin, or the scene in the headless daemon. `http` and loopback addresses do not render. |
| `asset` | An asset key uploaded to your Discord application. Used only when `useUploadedArt` is `true`. |
| `modelResolver` | How to find the model: `claude`, `codex`, `omp`, `pi`, or `antigravity`. Each reads that agent's saved session files, also for effort, tokens and prompts. |

The built-in entries are in [config/agents.json](config/agents.json). Reload the plugin after you edit `config.json`. The plugin ignores an invalid entry or field and logs it once; the rest still applies.

Model lookup has limits. Orca does not report models, so the plugin reads saved sessions, and only the four layouts above exist. Set `modelResolver` only for an agent that writes the same files as one of them. Any other agent shows its name in the tooltip.

## Troubleshooting

| Problem | Check |
| --- | --- |
| No readable `orca-plugin.json` | For Git installs, use a URL ending in `.git#v0.6.3` or `.git#main`. For local installs, select the folder that holds `orca-plugin.json`, not its `plugin` subfolder. |
| `RPC waiting` | Open Discord desktop and wait for the next poll. If it persists, open the plugin's logs in Settings and check the RPC operation and error code. |
| `RPC paused` | Click RPC to resume. Switching Incognito does not resume paused presence. |
| `Updating requires Orca 1.4.253 or newer` | Upgrade the Orca application, then restart it. Updating only the Discord Presence plugin does not add the missing updater command to Orca. |
| Cannot find the update control | Open the plugin's detail page in Settings > Plugins and click Run beside Discord RPC: Update installed plugin. It is not a status bar control. |
| No activity | Check that Orca and Discord desktop are open, the plugin is enabled, RPC is not paused, and Discord activity visibility is enabled. A workspace or agent is not required. |
| Agent name instead of a model | Check that the agent has a saved session for this workspace. Agents without a model resolver always show their name. |
| New agent shows a generated name | The plugin has no entry for the id Orca reported. Add it under `agents` in `config.json` (see [Adding a new agent](#adding-a-new-agent)). |
| Missing icon | Discord may not render the public image. Use uploaded artwork with the matching asset keys. |
| Missing repository button | The workspace needs a valid web-compatible Git `origin`. Incognito hides the button. |
| Presence changes unexpectedly | Stop any running headless daemon or duplicate development plugin. |

OMP lookup uses the standard `~/.omp/agent/sessions` layout. The plugin does not find custom profiles, custom `--session-dir` paths, or XDG-relocated OMP state.

## RAM and CPU

The current plugin uses Node built-ins for Discord IPC and has no npm runtime dependencies. A controlled comparison on Windows used the same Orca executable, a Ryzen 5 5500, and 12 logical CPUs. Both bundles were imported into isolated workers with presence paused, without Discord connections or workspace polling:

| Metric | Previous SDK bundle | Minimal IPC bundle |
| --- | --- | --- |
| Bundle size | 1,400,511 bytes | 52,927 bytes |
| Total working set | 136.5 MiB | 123.4 MiB |
| Private bytes | 42.1 MiB | 28.9 MiB |
| Private working set | 31.5 MiB | 19.5 MiB |

These numbers predate the agent registry and text format. The bundle is now about 70 KB, still with no npm runtime dependencies. The memory figures have not been re-measured.

The empty host worker in the same run used 125.2 MiB total working set, 31.0 MiB private bytes, and 21.3 MiB private working set. Startup and garbage collection vary between processes, so treat these as observations, not a memory floor or a promise about every machine.

Total working set includes shared runtime pages. Private bytes are committed memory; private working set counts resident pages exclusive to the process. Do not read the total as entirely additional, unique RAM.

A previous 30-second sample of the active SDK-based worker measured about 135 to 137 MiB total working set, with average CPU near 0.06% of total CPU capacity. Active usage of the new IPC build still needs a separate measurement. The tables exclude Orca, Discord, and short-lived polling children.

To poll less often, raise `pollMs`, for example to `30000`. That reduces periodic CLI work, not the worker's steady runtime footprint. Pausing RPC leaves the worker loaded; disable the plugin to make the worker exit.

## Node headless daemon

For scripted use, install Node.js 24 or newer and make Orca's CLI available on `PATH`. On Linux, run these commands from an Orca-managed terminal so `orca` resolves to Orca's CLI and not the GNOME screen reader:

```sh
git clone https://github.com/meryzennn/orca-discord-rpc.git
cd orca-discord-rpc
npm ci
npm start
```

Run `npm run status` to check it and `npm stop` to stop it. Its text matches the plugin's: both build the lines from the same format definition and agent registry. It shows the same status animations. Only the tooltips differ: the model is on the large icon and the branch on the small one. It reads the same configuration file and honours supported environment overrides.

To update a headless checkout from v0.3.0 onward:

```sh
node src/cli.ts update
```

It requires a repository-root checkout with no tracked edits and runs `git pull --ff-only` against its configured upstream. It restarts an existing daemon only when the checkout changed. An up-to-date check, failed pull, or local edits leave the daemon running; a stopped daemon stays stopped. For an older checkout, pull once and restart the daemon to get this command.

## Development

See [Development and testing](docs/DEVELOPMENT.md) for build commands, clean plugin snapshots, and the manual acceptance checklist.

Automated payload, lifecycle, typecheck, and bundle checks do not cover real Orca and Discord rendering. The repository runs a Windows, macOS, and Linux CI matrix; live behaviour on each OS needs its own validation.

## License

[MIT](LICENSE).
