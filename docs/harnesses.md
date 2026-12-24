# Using follow-me from your coding agent

follow-me ships one skill, `skills/follow-me/SKILL.md`, in the open Agent Skills format
(https://agentskills.io). It tells an agent how to drive the `follow-me` CLI. `porting.md` beside it
holds the steps for posting a review, which the agent reads only when asked to post. Every harness below
reads that file as-is, so installing means copying the `follow-me` folder into the directory the
harness scans. The skill needs the `follow-me` command on your PATH.
The agent does the planning: follow-me never calls a model and needs no API key, so it uses
whatever model and credentials your harness already has.

## Install

You normally do nothing here: the first time an agent runs `follow-me`, it copies the skill into
every detected harness at user scope and prints one `wrote` line per file, and it does so again
whenever the copy differs from the one shipped. The commands below are for installing into a
project, into a harness that was not detected, or by hand.

Run this from the repo root to install into every harness whose config directory exists in your
home directory:

```sh
follow-me install
```

| Flag | Effect |
| - | - |
| `--harness <ids>` | Install into the listed harnesses only. Comma-separate ids, for example `claude,codex`. |
| `--all` | Install into every harness in the table, even if it is not detected. |
| `--project` | Install into the current repo instead of your home directory, for a repo-local copy. |
| `--dry-run` | Print what would be written and write nothing. |
| `--list` | Print each harness with its skill directories and docs link. |

Each file prints as `wrote`, `unchanged` or, with `--dry-run`, `would write`. Running the command
again is safe. Harnesses that share a directory (Codex and the generic `agents` entry) produce one
file.

## Uninstall

`follow-me uninstall` takes the same flags as install, except `--list`, and removes exactly the
files install would write: each `<directory>/follow-me/SKILL.md` and `porting.md`, then the `follow-me` folder if
that left it empty. It never removes a parent directory or other files in the folder. Each file
prints as `removed`, `absent` or, with `--dry-run`, `would remove`.

```sh
follow-me uninstall                    # detected harnesses, home directory
follow-me uninstall --all --project    # every harness, this repo
```

Without `--harness` or `--all` it only visits detected harnesses, the same ones install picks, so
`--all` is the sure way to remove every copy at a scope.

For a manual install, copy the folder yourself. The folder is `skills/follow-me` in a checkout and
`node_modules/@shiyuphan/follow-me/skills/follow-me` in an npm install. A symlink works too.

## How each harness listens

In Claude Code the agent runs `follow-me wait` as a background Bash command. It exits as soon as
you post, and Claude Code delivers that to the session whether it is idle or in the middle of other
work. A quiet listener runs for just under two hours, the most a background command gets, then
wakes the agent once to start it again.

The skill's frontmatter also carries a Stop hook, `follow-me hook`. It holds a turn once when that
session has an open review with no listener of its own, names the command for each, and does
nothing in every other session. It needs no
settings change. Claude Code registers it when the skill is invoked and drops it on `/clear`,
`/resume` or exit; after that the `next:` line of the next `follow-me` call still names the
listener. `follow-me wait --off` stops listening. Three quiet rounds in a row, about six hours,
also stop it until the next `follow-me` call, and the page says so.

Elsewhere the agent runs `follow-me` again and again. Each call waits up to 90 seconds, or `--wait`
up to 300. What each harness allows one command:

| Harness | One command | A background command wakes the agent |
| - | - | - |
| Codex CLI | returns after at most 30 s and is polled for up to 300 s more ([source](https://github.com/openai/codex/blob/main/codex-rs/core/src/unified_exec/mod.rs)) | not documented |
| OpenCode | 2 minutes unless the model sets `timeout` ([tools](https://opencode.ai/docs/tools/)) | yes, so it can run `follow-me wait` |
| Gemini CLI | killed after 300 s without output by default ([configuration](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/configuration.md)), so keep `--wait` below that | no |
| Cursor, Copilot CLI | not documented | not documented |

The limits were read in December 2026.

## Where each harness looks

| Id | Harness | Project directory | User directory |
| - | - | - | - |
| `claude` | Claude Code | `.claude/skills/` | `~/.claude/skills/` |
| `opencode` | OpenCode | `.opencode/skills/` | `~/.config/opencode/skills/` |
| `codex` | Codex CLI | `.agents/skills/` | `~/.agents/skills/` |
| `cursor` | Cursor | `.cursor/skills/` | `~/.cursor/skills/` |
| `gemini` | Gemini CLI | `.gemini/skills/` | `~/.gemini/skills/` |
| `copilot` | GitHub Copilot CLI | `.github/skills/` | `~/.copilot/skills/` |
| `agents` | Any Agent Skills client | `.agents/skills/` | `~/.agents/skills/` |

The skill lands in `<directory>/follow-me/SKILL.md`, with `porting.md` beside it. Several harnesses read more than one
directory, and OpenCode, Cursor, Gemini CLI and Copilot also read `.agents/skills/`. If two copies
of the skill are visible, the harness keeps one and may warn, so install into one place per
harness.

## Claude Code

```sh
follow-me install --harness claude
# manual
mkdir -p .claude/skills && cp -R /path/to/follow-me/skills/follow-me .claude/skills/
```

Type `/follow-me`, or ask in plain words: "split this branch into a story of commits".

Docs: https://code.claude.com/docs/en/skills

## OpenCode

```sh
follow-me install --harness opencode
# manual
mkdir -p .opencode/skills && cp -R /path/to/follow-me/skills/follow-me .opencode/skills/
```

OpenCode lists the skill to the agent, which loads it through its `skill` tool. Ask in plain words:
"use the follow-me skill to clean up this branch". OpenCode also reads `.claude/skills/` and
`.agents/skills/`.

Docs: https://opencode.ai/docs/skills/

## Codex CLI

```sh
follow-me install --harness codex
# manual
mkdir -p .agents/skills && cp -R /path/to/follow-me/skills/follow-me .agents/skills/
```

Type `$follow-me`, or describe the task and let Codex select the skill.

Docs: https://developers.openai.com/codex/skills

## Cursor

```sh
follow-me install --harness cursor
# manual
mkdir -p .cursor/skills && cp -R /path/to/follow-me/skills/follow-me .cursor/skills/
```

Type `/` in Agent chat and pick `follow-me`, or describe the task. Cursor also reads
`.agents/skills/` and `.claude/skills/`.

Docs: https://cursor.com/docs/context/skills

## Gemini CLI

```sh
follow-me install --harness gemini
# manual
mkdir -p .gemini/skills && cp -R /path/to/follow-me/skills/follow-me .gemini/skills/
```

Describe the task. Gemini CLI activates the skill itself and asks you to approve it first.
`.agents/skills/` works as an alias and wins over `.gemini/skills/` when both hold the skill.

Docs: https://geminicli.com/docs/cli/skills/

## GitHub Copilot CLI

```sh
follow-me install --harness copilot
# manual
mkdir -p .github/skills && cp -R /path/to/follow-me/skills/follow-me .github/skills/
```

Name the skill in your prompt: "Use the /follow-me skill to split this branch". Copilot also reads
`.claude/skills/` and `.agents/skills/` in a repo.

Docs: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills

## Any other Agent Skills client

Clients that follow the open format scan `.agents/skills/` in the project and `~/.agents/skills/`
in your home directory.

```sh
follow-me install --harness agents
```

Docs: https://agentskills.io/client-implementation/adding-skills-support
