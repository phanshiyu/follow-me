# Manual

You talk to your agent and use the page. The agent runs the commands. This is what they do, for when you want to see behind that or run a step yourself.

## One command

An agent runs `follow-me` with no command. Each call does the next thing that is missing and ends with a `next:` line that says what to do:

1. With no plan for the branch, it writes `.follow-me/<branch>/prompt.md` and stops. The agent answers it by writing `draft.json` beside it.
2. With a draft that has problems, it prints all of them.
3. With a valid draft, it opens the page. On your own branch it then checks that every file parses and writes `<branch>-split`.
4. While the page is open, it prints what you flagged or asked.
5. Once you submit, it prints the report.

It decides whose branch this is from your git `user.email`. If you wrote every commit, it plans a split. Otherwise it plans a reading order for a reviewer. `--author` and `--reviewer` override the guess.

`follow-me help` lists what an agent uses during a review: `wait`, `reply`, `explain`, `show`, `report` and `coverage`. `follow-me help --all` lists every command.

## Your own branch

With the branch checked out:

```sh
follow-me split --base main     # snapshot, apply the agent's draft and open the page in one go
```

Without a valid draft, `split` writes `prompt.md` and stops. The steps are also commands of their own:

```sh
follow-me extract --base main   # snapshot the diff from main to the tip and list its units
follow-me prompt                # instructions and every unit, for the agent
follow-me check                 # print every problem with draft.json at once
follow-me apply                 # write the commits to <branch>-split
follow-me review                # open the page
follow-me report                # print the review as markdown; --json lists items to post
follow-me status                # plans, reviews, the lock and the split branch
```

`follow-me plan --naive` writes one `wip: <path>` commit per file without an agent, which is enough to try `check`, `apply` and the proof on any branch.

A unit is a text hunk (`h_…`), a whole file that cannot be split by line (`f_…`) or a mode change (`m_…`). The draft puts every changed line in exactly one commit, so `h_x:0-3,7` takes lines 0 to 3 and 7 of one hunk. The agent reads the rest of the format from [the skill](../skills/follow-me/SKILL.md).

### What apply guarantees

The new commits keep the trailers of the ones they replace, such as `Co-Authored-By` and `Refs`: the agent is told which code carried which, and `check` and `apply` warn of any that no new message holds. A `Change-Id` goes on one commit only.

`apply` builds the commits in a temporary index and points `<branch>-split` at them, or the branch you give with `--name`. It refuses the branch being split and any branch checked out in a worktree, with or without `--force`. `--force` only lets it move a branch follow-me did not create.

Then it compares the last commit's tree with your tip's, prints both, and exits with code 1 if they differ:

```text
created feature-split at 89ba87ecf8e0 from plan v1 (8 commits)
signing: off
proof: feature-split^{tree} ae948488c55a3606fa2419eb1c018fff8014093d equals feature^{tree} ae948488c55a3606fa2419eb1c018fff8014093d
```

Commits are signed when your git config signs them. `--sign` and `--no-sign` override that. Running `apply` again with the same plan prints `unchanged`.

`check` and `apply` also parse every file each commit writes: JavaScript, TypeScript, JSON, shell and Python. A commit does not have to build, but none should end in the middle of a function. Other file types are listed as skipped. `--syntax "<command with {file}>"` uses your own checker, and `apply --allow-syntax-errors` goes ahead anyway.

A commit can only hold lines that exist in the base or the tip. follow-me cannot recreate a version of a line that you typed and later deleted. [How it works](DESIGN.md) explains why nothing can fail to apply.

## Someone else's branch

```sh
follow-me extract --branch their-branch --base main
follow-me prompt --walk --branch their-branch    # the agent writes a reading order as draft.json
follow-me review --branch their-branch
```

Or let the agent run `follow-me --branch their-branch`, which walks through the same steps. Nothing is applied and no branch is written. You read the commits in order and comment on the code, and `follow-me report` prints a code review grouped by file. The agent may add concerns of its own, for you to keep or dismiss.

Read [the security notes](../SECURITY.md#reviewing-someone-elses-branch) before you review a branch you don't trust. follow-me runs none of its code and doesn't ask the agent to run its tests.

## On the page

Commits are grouped in the order they read: the story, the steps it calls, the details, then wiring. Pick any line, changed or not, to **Ask** or **Flag**. Both reach the agent at once. **Submit review** tells it you are done.

![A commit with a drawing of the request flow above its code, and a flag in the margin](../assets/screenshots/drawing-light.png)

- **Drawings.** The agent adds diagrams where a picture helps, and offers others as chips. Pick rows and press `d` to ask for one.
- **Pointers into the code.** When an answer names `path:12-14`, the page turns it into a chip. Hover to tint the lines and click to jump. An answer naming several places can be walked through step by step.
- **Definitions.** Cmd-click a name (Ctrl-click off macOS) to go to where it is defined, even in a later commit. Alt+Left comes back.
- **Coverage.** On your own branch, the agent runs your tests and passes the lcov file to `follow-me coverage <lcov>`. Lines the tests did not run are marked. follow-me runs no tests itself.

An unfinished review is saved as you go and comes back when you open the page again.

### Keys

`?` on the page lists them all.

| Key | Does |
| - | - |
| Cmd/Ctrl+K | Go to a commit, file, thread or action |
| `j` `k` | Next or previous commit |
| `n` | Next commit you have not read |
| `[` | Show or hide the index |
| Space, Shift+arrows | Pick rows |
| `a` `f` `d` | Ask, flag or ask for a drawing |
| `u` `U` | Next or previous open thread |
| `.` `,` | Step through the agent's walkthrough |
| `x` `X` | Next or previous line the tests did not run |
| `g` | Show or hide coverage |
| `v` | Mark the commit read |
| Cmd/Ctrl+Shift+Enter | Submit review |

## Handing off

After you submit, the page lists every item with its file and line on your branch, and you can leave any of them out.

![The submit dialog, counting flags, questions, open threads and commits read](../assets/screenshots/submit-light.png)

Ask your agent to post them. It reads `follow-me report --json` and uses `gh` or `glab`, after checking that the pull request or merge request is at the commit you reviewed, and only once you say yes. [The steps it follows](../skills/follow-me/porting.md).

## Listening

In Claude Code the agent runs `follow-me wait` in the background, which ends when you say something. Elsewhere the agent runs `follow-me` again and again, each call waiting up to 90 seconds (`--wait`, at most 300). [How each agent listens](harnesses.md#how-each-harness-listens).

## Commit messages

On your own branch, click a commit's title or body to edit it in place, or press `e`. **Rewrite** (`r`) asks your agent for three versions, shorter, plainer and leading with why. They arrive one at a time where the message is: ← → flips, Enter keeps the one shown, Esc drops them all, and `h` folds them away to read the code underneath. A rewrite keeps the trailers, a tracker key or conventional type in the title and issue references. A kept version of another length is shown in the old message's space until you ask for all of it or scroll past.

A changed message is a draft like a saved line: `z` takes the last one back and `Shift+Z` puts it back, and nothing in git moves until **Commit**. If only messages changed, your branch gets no new commit; the split branch is rewritten with them. On someone else's branch there is nothing to reword, so neither is offered.

## Committing the draft

While you review your own branch, the page follows the working tree. Each save shows in the commit it belongs to, marked as draft, and nothing is committed. **Commit**, in the header, turns that into commits:

- your branch gets one new commit, "Apply review fixes", made through your commit hooks;
- `<branch>-split` gets the page's commits, with each fix inside the commit it belongs to.

The dialog asks what the page cannot answer. Lines in no commit yet go into the commit you pick, or a new one with your message. A file the page only names, such as a binary or a submodule, is committed or left out as you say. A file git does not know is left out, or `git add` it first. A file you took out with `git rm --cached` is committed as removed and stays on your disk. If the draft changes while the dialog is open, it says what changed and waits for you to look.

follow-me commits what was on the page when you pressed, and checks every commit against it before it moves anything. It stops, says why and leaves your branch and index as they were when a file was saved since, a hook rewrote or refused the commit, you switched branches or started a merge meanwhile, the branch has a commit by someone else, a file would no longer parse, or `<branch>-split` is checked out or holds commits it did not write. **Try again** keeps your answers. If only the split could not be written, the branch keeps its commit and **Try again** writes the split.

You can commit in the middle of a review and carry on. The page then marks only what is new. Committing needs git 2.36 or newer, which can run your hooks on their own.

## A second round

Each `apply` saves the draft as a new plan version. A rebase, a merge or `follow-me extract` moves the review to the new code: unchanged hunks keep their commits and your threads come with them. The next draft answers each comment as `addressed`, `declined`, `deferred` or, for a question, `answered`. Commits added on top of the branch while the page shows the working tree do not move the review, since the page already shows their content.

## The server, and what stays on disk

One review server per user hosts every open review, from any repo or worktree. It listens on `127.0.0.1` and exits 30 seconds after its last review ends. If another program holds its port, it takes a free one.

```sh
follow-me review --detach       # start it in the background and return
follow-me review --no-open      # print the URL without opening a browser
follow-me review --wait         # return only when the review ends
follow-me server status         # its port and the reviews it hosts
follow-me server stop           # stop it; saved reviews are kept
```

Its record is in `$FOLLOW_ME_HOME`, else `$XDG_STATE_HOME/follow-me`, else `~/.local/state/follow-me`. Each worktree has its own `.follow-me/` folder, which git ignores, with one session per branch.

`follow-me clean` removes what no live session needs, such as sessions of deleted branches. `--dry-run` lists what would go, and `--all` removes `.follow-me/` entirely.

## Install, upgrade, uninstall

```sh
follow-me install               # copy the skill into the agents found on this machine
follow-me upgrade               # install the latest version, then refresh those copies
follow-me uninstall --all       # remove the skill from every agent's folder
npm uninstall -g @shiyuphan/follow-me
```

The first run of `follow-me` installs the skill for you, and refreshes it when it changes. Run `follow-me clean --all` in your repos before uninstalling if you don't want `.follow-me/` folders left behind. [Where each agent looks for skills](harnesses.md).
