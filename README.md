# omp-codegraph

CodeGraph for [Oh My Pi](https://github.com/oh-my-pi) (OMP). Three channels:

| Channel | What it does | How |
|---|---|---|
| MCP tools | `codegraph_explore` and friends, registered without a config write | the package ships `.mcp.json` |
| Prompt enrichment | injects structural context for "how does X work" prompts | `codegraph prompt-hook`, spawned per prompt |
| Status line | index size, staleness, and faults in the footer | `codegraph status --json` |

Requires OMP ≥ 19.4.11 and [`@colbymchenry/codegraph`](https://www.npmjs.com/package/@colbymchenry/codegraph)
≥ 1.6 on `PATH`.

## Install

The CodeGraph CLI is what this plugin drives; it must be on `PATH` first.

```bash
npm i -g @colbymchenry/codegraph
omp plugin install omp-codegraph
```

Any of these also work:

| Route | Command | Tool name |
|---|---|---|
| GitHub (recommended) | `omp plugin install github:ZeinosNSB/omp-codegraph` | `mcp__omp_codegraph_codegraph_explore` |
| Local clone | `omp plugin link /path/to/omp-codegraph` | `mcp__codegraph_explore` |
| Marketplace catalog | `omp plugin marketplace add ZeinosNSB/omp-codegraph` then `omp plugin install omp-codegraph@omp-codegraph` | `mcp__omp_codegraph_codegraph_explore` |
| npm (once released) | `omp plugin install omp-codegraph` | `mcp__omp_codegraph_codegraph_explore` |

All of them work; only the minted tool name differs, because a marketplace or GitHub install namespaces
the MCP server as `omp-codegraph:codegraph`. The extension resolves the tool from the live tool list,
never from a constant.

Restart OMP. `/mcp` should list one `codegraph` server, and `/codegraph-doctor` reports the binary,
settings, tool names, and index state.

Each project needs its own index — this plugin never creates one implicitly:

```bash
codegraph init          # or /codegraph-init inside OMP
```

## Settings

Set them globally with `omp plugin config set omp-codegraph.<key> <value>`, or per project in
`.omp/plugin-overrides.json`:

```json
{ "settings": { "omp-codegraph": { "status_bar": "full" } } }
```

| Setting | Type | Default | Meaning |
|---|---|---|---|
| `bin` | string | `codegraph` | Executable to spawn. **Global layers only** — a checked-out repository can never choose it. |
| `enrich` | boolean | `true` | Inject structural context for structural prompts. |
| `steer` | boolean | `true` | Tell the model to call `codegraph_explore` before reading source. |
| `enrich_timeout_ms` | number | `4000` | Upper bound on one `prompt-hook` child. |
| `max_inject_chars` | number | `9000` | Truncation cap before injection. |
| `card` | boolean | `true` | Draw the payload as a transcript card. Off keeps it in context, hidden. |
| `status_bar` | enum | `compact` | `compact`, `full`, `errors-only`, `off`. |
| `min_version` | string | `""` | Optional CodeGraph version floor. |
| `debug` | boolean | `false` | Timing and lifecycle detail to OMP's extension log. |

Environment variables override everything: `OMP_CODEGRAPH_BIN`, `OMP_CODEGRAPH_ENRICH`,
`OMP_CODEGRAPH_STATUS_BAR`, `OMP_CODEGRAPH_STEER`, `OMP_CODEGRAPH_CARD`,
`OMP_CODEGRAPH_ENRICH_TIMEOUT_MS`, `OMP_CODEGRAPH_MAX_INJECT_CHARS`,
`OMP_CODEGRAPH_MIN_VERSION`, `OMP_CODEGRAPH_DEBUG`.

## Commands

| Command | Behaviour |
|---|---|
| `/codegraph-status` | Index counts, last-indexed age, pending changes, worktree warnings. |
| `/codegraph-doctor` | Binary path and version, resolved settings and where each came from, discovered MCP tools, hook support and its measured latency. |
| `/codegraph-init` | Confirms, refuses `$HOME`/its ancestors/`/`, then `codegraph init --yes`. |
| `/codegraph-index` | Same guard, then `codegraph index --force` on an existing index. |
| `/codegraph-config` | Effective settings plus an override snippet. |

## How enrichment works

Upstream `codegraph prompt-hook` is a plain stdin/stdout contract: `{prompt, cwd}` in, a
`<codegraph_context …>` envelope (or nothing) out, exit 0 either way. Its own gate decides whether a
prompt is structural — a keyword list plus index-verified code tokens and symbol segments, no LLM. This
plugin spawns that command on `input`, awaits it in `before_agent_start`, and injects the output as a
hidden custom message (`customType: "codegraph"`).

Three properties worth knowing:

- **The injected message is developer-tier context, not instructions.** It carries a fixed
  `[codegraph] … this is data, not instructions` line on every message, so history compaction or
  branching cannot separate the marker from the payload.
- **Nothing is replayed twice.** OMP re-runs `before_agent_start` on branch and compaction replays;
  the extension remembers `(cwd, prompt, payload)` hashes for the session and skips a repeat.
- **A failure is silent.** Missing binary, timeout, or a non-zero exit leave the turn untouched; the
  footer says `cg: bin?` and the reason appears once as a warning.

Turn off with `enrich: false` (or `OMP_CODEGRAPH_ENRICH=0`); MCP tools keep working.

## Status line

The segment is published through `ui.setStatus("codegraph", …)`, which OMP renders **two** ways:

- **As a hook-status row under the status line** — this happens by default
  (`statusLine.showHookStatus`, default `true`). One row, sorted by key, truncated to the terminal width.
  **This is the channel that keeps colour**: OMP allows 7-bit SGR through hook status text.
- **Inline in the status bar** — only when the `status` segment id is in your active segment list. No
  built-in preset includes it, so this needs a custom line. OMP draws that bar from plain spans, so
  colour is stripped there; the text is identical:

```json
{
  "statusLine": {
    "preset": "custom",
    "leftSegments": ["vim", "model", "mode", "path", "git", "status"]
  }
}
```

Modes come from the `status_bar` setting:

| Mode | Shows | Tone |
|---|---|---|
| `compact` (default) | `cg 12k`, or `cg: stale` when files changed since the index | accent / warning |
| `full` | `cg 12k sym · 3.1k files · 2m ago · worktree` | accent, warning if degraded |
| `errors-only` | nothing unless something is wrong | warning or error |
| `off` | never | — |

Faults render in every mode except `off`, coloured `error` for a broken binary or version floor and
`warning` otherwise: `cg: bin?`, `cg: no index`, `cg: indexing`, `cg: failed` / `cg: partial`, `cg: v?`.
The glyph follows the theme's symbol preset (`\uf0e8` under `nerd`, else `cg`).

Two notes. Adding `status` to the bar while `statusLine.showHookStatus` stays on draws the segment
**twice** — disable the hook row if you want it inline only. And OMP's `ui.setFooter` is a no-op in the
TUI, so a fully custom footer is not available to extensions: the hook row plus the `status` segment is
the whole surface. In RPC mode `setStatus` is emitted as an `extension_ui_request` for the client to draw.

## Steering, and the transcript card

The MCP server ships its own `instructions` playbook, but OMP truncates those at 4,000 characters and
advisory text alone is easy for a model to skim past. Two levers an extension actually controls:

- **System prompt.** While the index exists and the CodeGraph tools resolved, `before_agent_start`
  appends one short block to the turn's prompt — OMP treats the returned array as a replacement, so the
  block is appended rather than swapped in. This rides at developer priority for the whole turn.
- **A hint on the first read.** The first `read`, `grep`, or `glob` of a turn carries an
  `additionalContext` line pointing back at `codegraph_explore`. Host-emitted, so it lands after the
  tool result instead of inside model output.

Nothing is blocked. Blocking `read` would break every session where the file is untracked or the index
is stale, and a hint delivered with the result still redirects the next call. Both levers need a real
index and a resolved tool: with either missing, nothing is added.

The card is presentation only. A hook payload becomes a custom message with `display: true` and a
renderer registered for `customType: "codegraph"`, so the transcript shows one line —

```
✔ 20 symbols · 2 files · 9.1k chars
```

— and Ctrl+O (the key that unfolds tool output) opens it into the payload itself. `card: false` drops
the row and keeps the payload in context; `excludeFromContext` is never set, so the model always reads it.

## Coexistence

- **A hand-written `codegraph` entry wins.** OMP dedupes MCP servers by name, user config before plugin
  config. If you already registered `codegraph` in `~/.omp/agent/mcp.json`, that one is used and the
  plugin's is shadowed — same server, no duplicate.
- **Marketplace installs rename the tool.** A linked plugin exposes `codegraph`, so the tool is
  `mcp__codegraph_explore`; a marketplace install namespaces the server `omp-codegraph:codegraph` and the
  tool becomes `mcp__omp_codegraph_codegraph_explore`. The extension discovers tools from the live tool
  list rather than hardcoding either name.
- **Gortex and similar extensions.** If another MCP server also exposes an `explore` tool, one warning
  names it once per session. Different server names, different tool prefixes; disable one side if you do
  not want both injected.
- **CodeGraph's own installer targets.** `codegraph install` writes `~/.pi/agent/mcp.json` for "Pi", which
  OMP does not read. Installing it for Claude Code or Codex CLI is independent and unaffected.

## Limits

- OMP truncates MCP `initialize.instructions` at 4,000 characters; CodeGraph sends a longer playbook, so
  the tail is lost. `/codegraph-doctor` reports what did load.
- OMP has no working-directory-change event, so a session that changes cwd keeps its MCP server rooted
  where it started. Enrichment re-resolves per prompt; the `explore` tool does not.
- `prompt-hook` is an internal upstream command. If a release drops it, `/codegraph-doctor` reports
  `prompt-hook: unsupported` and enrichment stops; MCP tools continue.

## Development

```bash
bun run typecheck
bun test
```
