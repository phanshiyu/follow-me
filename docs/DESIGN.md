# Design

follow-me splits a branch's net change into fine, ordered commits that read like
the author's thought process, lets a human review and comment hunk by hunk, and
hands the review back to a coding agent for the next plan version.

## The one idea that removes patching

Every unit comes from a single `git diff base..tip`. Hunks of one file are
disjoint in base coordinates, so a file's content after applying any subset of
changed lines is the base lines with the chosen `-` lines dropped and the chosen
`+` lines inserted. Order of assignment never matters and nothing can misapply.
There is no offset search and no fuzz. Two gates stand instead:

1. While parsing, every context and `-` line must equal the base blob at its
   position. A mismatch is a parser bug and aborts.
2. After projecting the last commit, every path's bytes and mode must equal the
   tip. Then git's own tree hash is compared once more after writing.

## Units

- `h_…` text hunk. The planner may take all of it, or a subset of its change
  lines (`h_x:0-3,7`). Every change line is used exactly once across the plan.
  A bare `h_x` takes whatever lines of that hunk no other commit claimed.
- `f_…` whole-file unit for content that cannot be projected line-wise: binary,
  symlink, gitlink, empty create or delete, type change.
- `m_…` mode flip of a text file present on both sides.

Ids are `prefix_` plus twelve hex of sha256 over path and hunk body without line
numbers, so moving the tip or re-extracting keeps ids of unchanged hunks.
Identical duplicates get `~2`, `~3` in diff order.

File existence per commit is derived from which change lines are applied, so
there are no separate create and delete units for text files.

## Plan, validation, apply

`validatePlan(diff, draft: unknown)` is pure and returns every issue at once or a
`ValidPlan` that carries each commit's projected tree changes. Only `plan.ts`
can construct a `ValidPlan`, so an unvalidated plan cannot reach the writer.

`writeBranch` builds commits with a temporary index file and `commit-tree`,
never touching the user's index or working tree. Author and committer come from
the tip commit and commit `i` of `n` gets committer time `tipTime - (n - 1 - i)`.
The branch ref moves only if it still points where the last apply left it.

Commits are signed when `git config --type=bool commit.gpgsign` is true; `--sign` and
`--no-sign` override it. `commit-tree` is plumbing and ignores `commit.gpgsign`, so apply
reads it and passes `-S` or `--no-gpg-sign`; `gpg.format` and `user.signingkey` then apply
as they do for `git commit`. SHAs are stable only when signing is off: openpgp, x509 and ecdsa
signatures differ on every run (ssh ed25519 happens to be deterministic). So the branch record
is what makes re-apply a no-op either way. `applied.json` stores the plan version, its hash,
the branch, its head and whether it was signed; when all match and the branch still points at
that head, apply writes nothing and prints `unchanged`. Otherwise `writeBranch` runs, and an
unsigned rewrite that yields the head the branch already has is `unchanged` too.

The split never lands on the branch being split, and never on a branch checked out in any
worktree, `--force` included; `--force` only lets apply move a branch follow-me did not create.
New blobs, trees and commits go to a quarantine directory inside the object store
(`GIT_OBJECT_DIRECTORY`, with the real store as an alternate) and are hard-linked in right
before `update-ref`, so a refused or failed apply leaves no refs and no objects.

### Syntax gate

A sliced commit may fail to build or pass tests, but every file it writes should still parse.
After validation, every `write` change of each commit is checked by extension. One worker thread
parses `.js .mjs .cjs .ts .mts .cts .json` (`src/syntax-worker.ts`): it compiles the source without
running it and answers only whether it parses. It takes one file at a time, none over 4 MB, and is
replaced when a file holds it for 5 s. A file it does not pass, and every other language, goes to a checker process run on a temp file with the projected bytes, whose verdict and message
stand: `node --check` for `.js .mjs .cjs`,
`module.stripTypeScriptTypes` in a child node for `.ts .mts .cts` (`node --check` does not strip
types, so it rejects valid TypeScript), `JSON.parse` for `.json`, `sh -n` or `bash -n` for
`.sh .bash` (bash when the shebang or extension says so), and `python3 -I -m py_compile` for `.py`
(`-I`, so no module of the repo under review is imported). These checkers run with the temp folder
as their working directory, so nothing of the repo is found from there, and node is the one that
runs follow-me.
Everything else is skipped and counted, as is a checker whose program is not installed; `.jsx`,
`.tsx` and yaml have no parser here. `--syntax "<command with {file}>"` replaces the table for every text
file, and runs from the checkout. The temp file keeps the repo's extension only when it is made of
ASCII letters, digits, `_`, `+` and `-`, so no name in the repo reaches the shell. Checks run four
at a time and identical bytes are checked once. The last commit equals the
tip by construction, so it is checked once and a failure there is reported as the tip's own state;
that file is then not checked in earlier commits, where the failure would be blamed on the split.
Any other failure prints as `commit <n>: <path>: <message>`, with commits counted from 1 as in every
issue `check` prints; `check` exits 1 and `apply` refuses
unless `--allow-syntax-errors`. The gate reads only the `ValidPlan`, so it adds no git calls.

### URL first

The syntax checks and the split take seconds on a large branch, so the bare entry and `split` do not
wait for them. They freeze the valid plan, host it and print the URL, then run the checks and write
`<branch>-split` (`src/checks.ts`). A plan the validator rejects still stops before hosting. A file
that does not parse is marked on the page and ends the call with a `next:` line. The plan is frozen
by then, so the fix is a rewritten `draft.json`: the next call freezes it as a new version and swaps
the page to it, comments and all. A swap for any other reason also moves the page first and writes the
split after. `apply` still refuses before it writes anything.

`checks/vN.json` records each version's run: `running` with the process id, then `done` with the
files that do not parse and why the split was not written. So:

- A CLI killed in the middle leaves `running` with its pid and start time. The next `follow-me`
  sees that no such process runs, even if the id is in use again, runs the checks again and writes
  the split; `writeBranch` is safe to repeat.
- Two runs can be in flight, the older one still checking a plan the page has moved past. Every
  write of the split holds `split.lock` and first asks whether its plan is still the latest, so the
  branch never moves back.
- A report waits for a run that is still writing the split, so it does not come back first.
- `apply` with a page open swaps the page before it writes, so a write git refuses is recorded and
  shown there. `--allow-syntax-errors` on a blocked page writes the split of the plan it shows.
- A review submitted or ended in the middle changes nothing for the run, which belongs to the CLI,
  not the server. The split is written as usual and the call ends with the report. If files do not
  parse, the report says the split was not written.
- An agent woken by a background listener cannot start it while its own call is still running. So
  in Claude Code the checks and the split run in a process of their own (`follow-me checks`, its
  output in `checks/vN.log`). The call waits 3 s for them, prints what they said when they are done,
  and otherwise returns saying they are still running. The listener wakes the agent if they do not
  pass, and `follow-me` names them while they run. Other harnesses run them in the call, as before.
  The cursor's lock is never held while a report waits for the split.

## Review loop

`.follow-me/<branch-slug>/` holds `session.json` (the anchor), `draft.json`
(planner output), `plans/vN.json` (frozen on apply, deduplicated by hash),
`reviews/vN.json` (written once when a review ends), `reviews/vN.draft.json` (autosave of an
unfinished review), `checks/vN.json`, `applied.json` and, while apply runs or the review server hosts the session,
`lock`.
One writer per file.

Comments anchor to `(commit index, unit id, optional change lines)`, a commit
message, a commit position, or the whole plan, and snapshot the message and path
they pointed at. A comment is answered when a later plan lists it in
`responses`; nothing is stored on the comment. Unanswered comments are warnings,
not errors, so a human can still apply.

Two planners write the same draft format. An agent reads `follow-me prompt`
and writes `draft.json` itself; follow-me never calls a model. `follow-me plan --naive`
needs no agent: one `wip: <path>` commit per touched file in diff order, so the pipeline runs on a
real branch with no planner. `scripts/dogfood.sh` runs it on this repo's last commits in CI.

## The reviewed repository is untrusted

A reviewer runs follow-me in a checkout of a branch someone else wrote, so file names, links and
file contents there are hostile input.

A branch can commit a symbolic link where follow-me keeps its files, or where
`install --project` writes the skill. `src/links.ts` checks every part of a path below the repository
root with `lstat` before follow-me reads, writes or removes it, and refuses a link by name.
Opening a session or running `clean` also walks all of `.follow-me/`, so a link in another
branch's session folder stops the command too. The parts of the root itself are the user's own
and may be links, as `/tmp` is on macOS.

A branch can also commit ordinary files under `.follow-me/`: an anchor with a base ref that
leaves commits out of the diff, a review the agent would take for the user's, a port, a coverage
run. follow-me writes `.follow-me/.gitignore` as `*`, so it never tracks anything there itself,
and opening a session or running `clean` refuses when the index holds any entry under it, in any
letter case (`trackedUnder` in `git.ts`). The server goes through the same check when it
registers or swaps a session. Reviewing that branch still works from another checkout with
`--branch`, since its files are then not in the working tree.

A submodule mounted at `.follow-me/`, or inside it, gets past the index check: after `git clone
--recurse-submodules` and a checkout of another branch, git leaves the folder on disk, tracked by
nothing. The same walk that looks for links therefore refuses any entry named `.git`.

`git cat-file --batch` takes one name per line, so `catBatch` refuses a name holding a newline, or
ending in a CR, which git would strip. `-Z` would carry any name, but it needs git 2.41 and nothing
else here needs one that new.

git reads a bare name as a tag before a branch, and a fetch brings tags along. `resolveCommit`
tries `refs/heads/<name>`, then `refs/remotes/<name>`, then the name as given, so a tag called
`main` cannot become the base and hide files. A full object id skips the lookup. `currentBranch`
reads the full ref of HEAD, since the short form is `heads/x` when a tag is also called `x`.

## Many sessions

State is split so concurrent sessions share nothing they write.

- `.follow-me/` sits at `git rev-parse --show-toplevel` of the cwd. In a linked worktree that is
  the worktree itself, not the main checkout, so each worktree has its own `.follow-me/` and its
  own `.gitignore` in it. Two repos are two roots.
- Within a root, each branch has its own `<slug>/` directory. Slugs map `/` to `-`, so `a/b`
  and `a-b` would collide; `session.json` names its branch, and the second branch is refused.
- The only thing worktrees share is the repo: refs and the object store. Split branches are
  `<branch>-split` per session, so two worktrees write different refs, each by compare-and-swap.
  Objects are content-addressed and adopted with link, which never overwrites.
- Two agents on the same session is the one real shared writer, so apply, review and walk hold
  `<slug>/lock`, and the review server holds it for as long as it hosts the session. The lock is written whole to a temp file and linked into place, which fails
  like `open(wx)` when it exists. It records the pid; a lock whose pid is dead is taken over, and
  release removes it only if it still carries this process's token.
- Every session of a user shares one review server; see the next section.

`follow-me clean` converges a root to what live sessions need. It removes sessions whose branch
is gone, review drafts at or below the latest finished review, and locks, `*.<pid>.*.tmp` files
and object quarantines whose pid is dead. Plan versions stay; reviews refer to them. `--all`
removes `.follow-me/` and refuses while a live process holds a session.

## One server, many sessions

A user runs one review server, and it hosts every session they are reviewing, across repos and
worktrees. Its record lives in a per-user state dir, `$FOLLOW_ME_HOME`, else
`$XDG_STATE_HOME/follow-me`, else `~/.local/state/follow-me`, as `server.json`
(`{ pid, port, startedAt }`), with `server.log` beside it for a detached server's output. The
record is claimed like the session lock, by linking a complete temp file into place, so two
servers starting at once cannot both own it; the loser closes and attaches to the winner. A
record whose pid is dead or does not answer as ours is replaced.

The server keeps a registry, `Map<SessionId, HostedSession>`. A `SessionId` is 12 hex of sha256
over the session directory, so registering the same session again returns the same id and URL
instead of a second copy; registering it with another plan version is refused until the first
review ends. Each session is served at `/s/<id>/` with its API under `/s/<id>/api/`. An ended
session leaves its finished report with the server until it stops, so `GET /s/<id>/api/report`
still answers and an open page's hand-off can show it. `/` lists every session with its repo,
branch, mode, version, open threads and comments, leaving zeros out, `/api/sessions` returns
the same list as JSON, and `/api/health` answers `{ "app": "follow-me", "pid" }` so a CLI can tell
our server from another program on the port.

`review` and `walk` prepare the plan under the session lock, then find the server: a live
`server.json` record, or a `--port` that answers as ours. If one runs, the CLI registers the
session with `POST /api/sessions` (session dir, mode, version, plan hash, lock token), prints the
URL and exits. Otherwise the CLI becomes the server in the foreground and waits for its own review
to end, or with `--detach` starts `follow-me server run` as a detached process and registers with
it. The registration carries the CLI's lock token and the server takes the lock over by token
before the CLI lets go, so exactly one live process owns a hosted session's lock and there is no
gap for another to take it. Running `review` again while the server holds the session prints the
same URL.

Ending a session writes `reviews/vN.json` exactly as a single review always did, removes the draft
and releases the lock. The server exits on its own once it has hosted no session for 30 seconds
(`FOLLOW_ME_IDLE_MS` overrides this, for tests), so a review started right after another reuses it.
`follow-me server stop` sends SIGTERM to the recorded pid, but only if that pid answers as our
server on the recorded port. On SIGTERM or Ctrl-C the server releases every lock and writes no
review; autosaved drafts come back when the session is opened again. It removes `server.json` on
every exit.

A `--port` held by our own server means attach. Held by anything else, the server listens on a
free port and the CLI prints `port N is in use by another program, using M`. Binding never fails
with EADDRINUSE.

## Reviewer mode

The same engine serves a second persona, chosen by whether a split branch was applied for the
session: after `apply`, `follow-me review` is the author's review of their own plan; without it, it is
a reviewer meeting someone else's branch. The reviewer reads the commits in order and comments on the
code. Nothing is applied and no branch is written. `walk` is an old name for `review`.

A reviewer's plan has no new format. A commit and any unit ref may carry `narration`, which the page
shows as the agent's note, and validation passes it through to `ProjectedCommit`. A unit entry with a
note serializes as `{ "unit": "h_x:0-3", "narration": … }`; without it the entry stays a plain string,
so older plans and their hashes are unchanged. Both prompts carry the same session data and name the
same skill section; the section says what each mode is for, and reviewer mode adds a note only where
it adds to the commit body, and concerns.

A commit may carry `section`, one of `story`, `steps`, `details` or `wiring`, naming the top-down rule
that put it there, so the page can group commits under it. Any other value is a `malformed` issue. It
serializes right after `message` and only when present, so plans without it keep their hash, and
validation copies it to `ProjectedCommit.section`. Sections never go back: a commit whose section
ranks below an earlier commit's is a `section-order` issue naming the first such commit, to move
ahead of or to change the section. Re-checks of a frozen plan pass `frozen` and skip the rule, so a
plan frozen while it was only a warning still fits; `plan --naive` writes no sections.

`Review.mode` is `split` or `walk` (the wire name of the reviewer's mode), and a file without it reads
as `split`. A reviewer's review is a code review for the author, not plan feedback, so `lastReview`
ignores it: its comments never reach the planner as comments to answer. Every review, of either kind,
is written to `reviews/vN.json`, so one plan version gets one review. Older builds wrote reviewer
reviews to `reviews/walk/vN.json`; those are still read (`feedback --walk`, `status`).

## The review page

The page is a React app in `ui/src`, built with Vite. Its logic lives in `ui/src/lib`, with tests beside it.

A hunk reads as it stands in its commit (`rowsOf`). The commit's own lines are the change, removals
struck through. Lines earlier commits added are context, lines they removed are gone. Lines later
commits remove are context, and lines later commits add fold into one row per run, naming every
commit that brings them. With one commit the row links to it; with several it opens the list. The
gutter shows base and tip line numbers (`lineNumbers`), computed from each hunk's base start shifted
by earlier hunks of the file. Comments still anchor to change indices on the wire and are displayed
by tip line number (`describeLines`).

A commit and any unit may carry `diagram`, Mermaid source, beside `narration`. It parses like
narration, and `parsePlanFile` rejects one whose first line does not name a Mermaid diagram type.
The page draws a commit's diagram under its message and a unit's above its hunk, across the text
column and the margin; a click opens it in a lightbox that zooms and pans. There is no side panel: a
diagram is never narrower than the code it explains. See "Drawings" for when the agent draws.
Mermaid is bundled with the page and loaded only when there is a diagram to draw. A diagram that
does not render says so in one line, with Mermaid's error text and the source folded under it.

A diagram may come from a stranger's branch, and Mermaid writes links and images into what it draws,
so the page passes the SVG through DOMPurify once more (`lib/inertSvg.ts`), keeping what drawings
are made of. No `<a>`, `<image>`, `<use>`, `<style>` or `<foreignObject>` is left, and no `href`. A
value may call only colour, sum and transform functions, and `url()` only into the drawing. A style
attribute may set only custom properties and the paint and text properties Mermaid writes. A link's
words stay. Nothing in a drawing can load, navigate, run or restyle the page. A diagram cannot pick
its own theme, since Mermaid's `auto` one needs a style sheet.

### Staying quick on a large branch

A branch of 50 commits and 200 files is about 10,000 rows. These keep a press under 100 ms there,
and `ui/src/components/Work.test.tsx` counts the work:

- Review and page state sit in two small stores outside React (`ui/src/lib/external.ts`). A commit,
  file, hunk or card subscribes to its own slice, so a press renders what it changed and nothing
  else. What is worked out from the whole branch (line numbers, line owners, threads by hunk) is
  worked out once.
- React keys stay with a thing while its code changes (a commit's title, a hunk's start in the base,
  a row's base line or added words), so a new plan version patches rows in place. Words typed on
  picked rows are filed under the same names.
- A commit's body is `content-visibility: auto`: off screen it is not drawn, though its text is
  still there for the browser's find. Its height is an estimate until then, or the height it had
  when last drawn, so every jump, and the place kept across a new plan version, goes through
  `ui/src/lib/scroll.ts`. It corrects the landing while the page takes its real size, in the frame
  that changes it, and a later jump calls off one still gliding. A margin is laid out, and a file
  bar asked whether it is stuck, only when its commit comes near.
- Syntax colour and word marks are on the hunks within a screen and a half of the viewport only.

`node scripts/bench-page.ts <dir>` times it in Chrome on such a branch and gates nothing.

### The look: Margin

The page reads as a manuscript (`ui/src/index.css` holds every token). Warm paper and ink in a light
and a night palette, Newsreader for titles, commit messages and the agent's words, Geist for the
controls and the reviewer's words, Geist Mono for code. Ochre marks structure (numerals, where the
reader is), violet ink the agent, amber what waits on a decision, vermilion only blockers and
errors, emerald and rose the diff. Coverage is drawn in muted ink, and a concern colours nothing but
its severity, since the rest of it is the agent speaking. A commit is a chapter with its number
hanging in the left gutter, or leading its kicker line where the gutter is too narrow; the kicker
names the section and the type of a conventional title. Its Read box and ⋯ stay under the page
header while it is read, and the bar of the file being read sticks on the same row, so the two cost
36px between them, and while a file's bar is in that row it is the row's ground; the title is said
once, on the page, since the header and the index already name the commit being read. Only the
chapter shows a conventional title's prefix, as its kicker; everywhere else writes the bare title. A window under
500px tall lets both scroll away. A chapter ends in one row, Mark read & continue. A hunk is
captioned code on a tinted paper with a lit rule at the gutter's edge, word marks set as a
proofreader's (highlighter under added words, a pen stroke through removed ones), and a mark in the
gutter over the rows a concern or a thread names. Shape says which, so colour is never the only
sign: a violet hollow diamond for a concern, an ochre dot for a thread, a vermilion triangle for a
blocker nobody has decided, with a stroke down a run of rows. Coverage is a bar in the first pixels:
faint where covered, dashed where missed, half and half where partly. A saved draft row has a dotted
rule where the others have a solid one, and picked rows set their numbers bold. A blocker also shows
on its index dot and its tick on the title page's spine, and the marks' names say blocker. A file
deleted whole is set in muted ink with no token colours. The coverage bar lies over the gutter's
first pixels, so showing or hiding coverage moves no code. The agent's tables are set like the
notes: hairline rules, small-caps heads, tabular figures. A body cell of prose longer than 16
characters keeps 16ch (`markdown.ts` marks it), so a column never crushes below a reading width, and
code in a cell never breaks. A table or code block wider than its column scrolls sideways in its own
frame and fades the edge with more beyond it: the `scroll-fade-x` mask on the frame's own scroll
timeline, so no listener and no paper colour, and a frame that fits does not fade. Focused, its ring
sits inside the frame and the mask keeps a 2px band for it, since a mask clips whatever is drawn
outside.

In the margin a note has no box: a rule down its side says who began it, grey for the reviewer and
violet for the agent. Turns by one author join under one byline, the opening words stay outside the
capped scroller, and a decided concern folds to one line; a kept one says its severity there and
opens to the whole concern.

The header holds the spine (one bare segment per commit, between Prev and Next, over "4 / 7 ·
title"), the agent's state, Submit review and ⋯. The branch joins it once the title page has
scrolled away, and Back takes its place while a jump is open, so the spine never moves. Coverage's
figure, its stale files and the way to the next line not run are in ⋯. A step through the threads
says where it landed in the title's place. While the server is away a strip lies over the top of
the page, pushing nothing down. On a phone the arrows take both rows and the spine only shows the
place; past 20 commits it gives way to the count. On a phone what a finger presses in a thread is
44px: its actions, its ⋯, a concern's severity and a kept concern's line, and every control of a
commit message.

The title page sets on the chapters' text column, under follow-me's mark where a chapter hangs its
number: the branch, its size and what is open, the spine with marks, and Begin reading. The branch
discussion, with Ask about the branch, sits in the margin. The index lists bare titles under section
names with two marks, a violet count of the threads waiting on the reviewer and a dot for concerns,
and the top edge of its foot fills as commits are read. One selector counts open threads (on
commits, on the branch and left without a place) for the title page, the end card and Submit;
concerns are counted apart.

On a wide page (1280px with the index open, 1100px without) each commit with something to say beside
its code is a text column, at most about 760px, and a margin, and every note (threads, concerns,
carried threads, answers, narration, the comment box) sits in the margin level with its row
(`components/Margin.tsx`, `lib/margin.ts`). Notes stay in the DOM right after their row, so reading
order and the rows' listbox are unchanged; an engine per commit measures rows and notes in one read
pass and positions the notes in one write pass, on resize, font loads and notes coming or going.
Notes stack in reading order 8px apart and may run on beside the next hunk; a hunk's block only
grows when a later note would be pushed off its row, never the commit's opening, and room is added
after the chapter's end only for a note that runs past it. A thread's conversation (its opening
words and replies) is capped at 60% of the screen and scrolls inside itself past that
(`Conversation.tsx`), so a long talk never shoves the notes below it; who opened the thread, the
waiting line and Reply and Resolve stay outside the cap. The newest turn with a drawing or a table
also stands outside it, shown whole, with what came before scrolling above it and what came after
below. A conversation rests on the newest words, the bottom or the newest turn's first line when
that turn is taller than the frame, and follows each reply unless the reader has scrolled up; a fade
marks an edge with more beyond it, the wheel goes on to the page at either end, and only a frame
that scrolls is a named region the keyboard stops on. A hairline leader joins each note to its row,
short of bare words, and none runs to a thread folded to one line; hovering or focusing either
lights both; on a row only the gutter takes the tint, so an added row and a removed one still read
apart. Below the breakpoint notes fall back inline under their rows.

Type, labels and corners each come from a short list. Text is set at 11, 13, 15, 17, 20, 26, 34 or
48px; Tailwind's `xs`, `sm` and `base` are mapped onto that scale, and code in a sentence is 0.875em
rounded to a whole pixel. There are two label styles: headings in Newsreader small capitals, and
everything that says who, when or how much in 13px Geist, in sentence case (`meta`). Old-style
figures are for folios, the commit numbers, and lining figures everywhere else. Chips have 2px
corners, cards, fields and buttons 4px, popovers and dialogs 6px. Inline code is a tint of the ink
with no border, so a line with code is as tall as one without, and a numbered list keeps the
browser's numbering, so one resumed after a code block carries on (the sanitiser keeps a numeric
`start` on lists).

A toast holds what the agent said: at most two at once, one on a phone, and more fold into one.
Opening the header's list of new answers puts them away. With notes in the margin the toasts sit at
the left, over the index, so they never cover a note. Dialogs keep their title and buttons in place
while the body scrolls; the key sheet takes focus itself. The ⌘K list is grouped by kind, sets each
entry in the voice it has on the page, and leads with the next unread commit, so Enter on an empty
box never starts a submit.

## Definitions

`GET /s/<id>/api/definition?name=&from=` answers `{ candidates }`, where `Candidate` is in
`src/types.ts`. `name` must be an ASCII identifier, else 400. `src/definition.ts` holds one table of
definition patterns per language, chosen by file extension: JS and TS, Python, Go, Rust, Java and
Kotlin, Ruby, C and C++. Each pattern is written in the subset that JS regexes and POSIX ERE read
alike, so the same text is the `-e` of one `git grep -n -E -I -z` over the tip commit (never the
working tree) and the filter that keeps a match only when a pattern of its own file's language
matches it. A few patterns also carry a JS-only `reject` for statements that look like a definition
without lookahead, such as `return parse(s)` in Java.

A match whose tip line is a row of one of the plan's hunks gets that `unit`, the body `row`, and the
0-based `commit` that writes the row; for a context row that is the first commit taking the unit.
Anything else gets nulls and a `preview` of up to 8 tip lines, read with `cat-file --batch`. The page
reads an in-plan definition from its hunk, so the server sends its preview empty; `follow-me show`
prints it either way. Candidates rank by the asking file, then its directory, then the rest, in grep
order, at most 10. Matches are cached per name and file lines per path in the hosted view, which a
version swap replaces, so the cache never outlives its tip.

## Coverage

follow-me never runs tests. The agent runs the project's suite with coverage at the branch tip and
hands the lcov over with `follow-me coverage <lcov> [--test <id> [--at <path:line>]]`, which writes
`.follow-me/<slug>/coverage.json` atomically:
`{ tip, takenAt, files: { <path>: { lines: { <n>: hits }, branches?: { <n>: [taken, total] },
functions?: { name, start, end? }[] } }, tests?: { <id>: { at?: Loc, lines: { <path>: number[] },
branches?: { <path>: { <n>: number[] } } } } }`, with `Loc = { path, start, end }` in tip lines.
A test's `branches` holds one count per `BRDA` branch of the line, in lcov's order, so a later
reader can tell which outcome each test took at each decision; `functions` are the `FN` records. `src/coverage.ts` holds the parser, the merge and the counts; `session.ts` owns the file.

- **Parsing.** `TN`, `SF`, `DA`, `BRDA`, `FN` (`<line>,<name>`, or lcov 2's `<start>,<end>,<name>`)
  and `end_of_record` are read; every other `KEY:` record is skipped. A line that is not a record, a
  bad `DA`, `BRDA` or `FN`, a hit before any `SF` and a file with
  no `SF` are errors that name the line. Records of one file are summed, and a branch counts as taken
  when any record took it, so `[taken, total]` is per line over distinct branch ids.
- **Paths.** An `SF` path is absolute, else relative to the cwd and failing that to the repo root,
  with symlinks resolved, then made repo-relative. A path outside the repo, or one the tip's tree
  lacks (generated files, node internals), is dropped. When nothing is left the command refuses and
  says to run it from where the tests ran.
- **The tip check.** Lines are only tip lines if the files were the tip's when the tests ran, so a run
  is refused with "coverage must be taken on the tip; these files differ: …" when any covered path
  differs between the working tree (or index) and the tip, by `git diff --name-only <tip>`.
- **Runs.** A plain run replaces the whole file; its `TN:` blocks, when named, become `tests`. A
  `--test` run adds one test (its lines with a hit, `at` from `--at`, the line where the test is
  declared) and folds its hits into `files`
  by the larger count, so a per-test run never inflates an aggregate one and repeating it changes
  nothing. A `--test` run against another tip starts over.
- **Changed lines.** The summary line counts the branch's added rows that the run calls executable,
  that is rows with a `DA` record, and how many were hit: "coverage for N files at <tip>; M of K
  changed lines covered". A `--test` run says first what it recorded for that test alone,
  `recorded test "<name>": N changed lines, M branches` (branches taken on added rows), then the
  same summary prefixed `running total of T tests:`, so per-test runs do not read as one count.

The server serves the file at `GET api/coverage` (404 before the first run), read from disk on every
request so a restarted server has it, plus `stale`: the covered paths whose content differs between
`coverage.tip` and the hosted tip (all of them when that commit is gone). A new plan version for the
same tip reorders commits but changes no line, so it stales nothing, and a swap never touches the file.
When the session is hosted, `follow-me coverage` posts `api/coverage` and the server emits
`{ type: "coverage", tip, takenAt }`; the page reloads its marks from `api/coverage`, and `api/state`
stays small. The event is the agent's own act, so `watch` and the entry do not print it.

The bare entry mentions coverage once: its launch output says to run the tests with coverage when the
session has no `coverage.json`, with the lcov written to `.follow-me/<slug>/lcov/all.info`. That
directory sits inside the session, which `.follow-me/.gitignore` hides and which goes with the session,
so no run leaves a file in the repo and `clean` needs no rule for it. A test run runs the branch's
code, so on someone else's branch follow-me asks for none, per-test runs included; `coverage` still
takes one the user asks the agent for. A state map needs per-test runs
for its badges and its "Not driven" list, so while a reply of the hosted review carries a map and no
run has per-test detail, `reply --map`, an aggregate `coverage` and every listening `next:` name the
per-test shape: `coverage --reset`, then one `coverage <dir>/<n>.info --test "<name>" --at <path:line where it is declared>`
per test run alone. The report uses only files that are not stale: the markdown adds
"coverage: M of K changed lines" under each file heading, and `report --json` gives each flag and kept
concern over added rows `covered`, true when every executable added row it points at ran.

## Drawings

A picture can save a reviewer a lot of reading, so diagrams come from two sides: the agent draws
where it judges one helps, and the reviewer can ask for one anywhere, at any time.

- **The agent draws first.** The skill tells the agent to put a `diagram` on a commit or unit
  wherever a picture says what code and prose cannot: data crossing modules, a state machine, a call
  sequence, the before and after shape of a structure. The bar is "it helps the reviewer", not
  "every commit gets one"; `check` counts no diagrams. Where the agent is sure, it draws; it offers
  (next section) only a picture it is unsure the reviewer wants, typically a state machine with a
  `--map`, which costs a reply round. The offer limits stay at one per commit and three per plan:
  with the reviewer able to ask for anything, more chips would only be noise.
- **The reviewer asks.** `Comment.draw: true` marks a reviewer's question that asks for a diagram,
  a *drawing request*. The page posts one with one press, no box: Draw on the picked rows (a `hunk`
  anchor with `offsets`, like Ask), and Draw this commit (a `message` anchor) from the commit's ⋯
  menu and ⌘K. A whole hunk is its rows picked. The body may be empty: it holds only what the
  reviewer adds about what to draw (by editing the request), and every renderer derives "a diagram
  of lines 12–20" from the anchor, so nothing frozen at post time goes stale when commits renumber.
- **One path with offers.** Accepting an offer is a drawing request that names its offer, with the
  offer's label as its body. `parseComment` sets `draw` on every comment that carries `offer`, so
  review files written before `draw` existed read the same, and every reader (server, CLI and page)
  asks one field; a re-saved file gains the field, which no reader minds. `draw` is exactly `true`,
  only for a reviewer's question on a `hunk` or `message` anchor (a 400 otherwise), and a `PUT`
  cannot add or drop it, as it cannot change `offer`. A second request on the same anchor while the
  first still waits returns the first one's id and emits nothing, so a double press or a key repeat
  costs the agent one turn, not two.
- **The agent's line.** One function, `drawingLine` in `prompt.ts`, prints every request:
  `Reviewer asked for a diagram of <place>[: <words>]. Reply with follow-me reply <cid> --diagram
  <file>.` The place is `path:a-b (commit N)` in the picked rows' tip lines (as `describeAnchor`
  prints a pick, base lines when only removals are picked), the hunk's tip lines when no rows are
  picked, and `commit N` for a commit; an accepted offer's place is its unit or commit. The words are
  the offer's label, else the reviewer's body when it is not empty. ` --map <file>` is appended only
  for a `state-machine` offer, the one picture a map belongs to; the skill says a stateDiagram takes
  one. The offer id is not printed: the agent answers by comment id.
- **Waiting.** A request waits while the reviewer spoke last on it: no reply yet, or a reviewer reply
  after the agent's ("redraw it left to right"), the rule `waitingSince` already applies on the page.
  The entry's `next:` names the oldest waiting request of the hosted review, on this version or a
  carried one (`fetchWaitingDrawings`, which replaces `fetchWaitingOffers`). An agent reply in words
  only (declining, or answering in prose) ends the wait like a diagram does.
- **The report.** A drawing request is a question, listed under Questions as "Reviewer asked for a
  diagram" plus its words. `report --json` gives a drawing request the body "Asked the agent for a
  diagram." when it has no words, and for any question puts the latest agent diagram as a `mermaid`
  block after the body, outside the Answer details, which keep only words and are left out when
  there are none. Every mermaid block, in both reports, is fenced by `fence()`, which outgrows any
  backtick run in the source. Like every question, a request starts out of the hand-off (the page excludes it as it posts); the reviewer can include it.
- **On the page: diagrams are never in the margin.** A thread whose opening or any reply carries a
  diagram (a drawing request answered, a question answered with `--diagram`, an `explain
  --diagram`) sits full width in the text column: under its last picked row when it names rows,
  where a narrow page already puts cards, else at its place, above the hunk for a hunk and under the
  message for a commit, where plan diagrams and offer chips sit. The diagram opens in the lightbox.
  A thread with several diagrams shows the latest and folds the earlier ones into a disclosure.
- **Wide words leave the margin too.** A thread whose agent's latest words (its last reply, else the
  opening of a thread it started) hold a table, or a code line longer than `MARGIN_CODE_COLUMNS`
  (48), takes the same full-width place. The rule reads the markdown (`isWide` in
  `ui/src/lib/markdown.ts`), never the rendered width, so a thread cannot flip between the margin
  and the column as it lays out. Earlier wide words and the reviewer's own stay where they are:
  every table and code block scrolls sideways in its own frame, which is a named keyboard stop only
  while it scrolls, so nothing is ever cut off.
- **Breaking out spans the margin too.** On a wide page every thread that takes the full-width
  place (a diagram, a table, wide code, a waiting request), and every diagram of the plan, spans
  the text column and the margin together (`MarginSpan` in `components/Margin.tsx`), so it gets
  the page's whole width rather than the code's. The margin engine treats it as a barrier no note
  shares a line with: notes whose rows come after it start at its bottom edge, and a note above that
  would run into it is set in line, in the text column under its own row. Nothing is ever pushed
  down to make room, so no blank stretch of code opens above a reply. Which notes are in line is
  worked out again on every pass from a page with none, so it follows replies, resizes and fonts.
  Below the breakpoint a spanning thread keeps to the text column.
- **Sizes of a diagram** (`lib/diagramSize.ts`). A diagram is shown at its own size, and shrunk to
  its column while that keeps its smallest text at 11px or more, the smallest size on the type
  scale. If all of it would need smaller text, it is not squeezed: it is shown with its text at 12px
  and scrolls sideways, fading the cut edge. It has no height limit. The viewBox is cropped to what
  is drawn, 12px around, badges included. The lightbox's Fit enlarges a small drawing up to 250%,
  and it opens the same way: fitted, or at 12px text from the drawing's start. Its toolbar zooms,
  fits and copies the Mermaid source; nothing under a drawing repeats the source.
- **Waiting on the page.** A request on picked rows waits as a note in the margin beside them, like
  any question, then, drawn, takes the full width under the same rows. A request with no rows (an
  accepted offer, a whole hunk, a commit) waits where its drawing will land, so pressing a chip never
  sends the card to the bottom of a long hunk; the full-width pulsing placeholder goes. Carried
  threads follow the same rules at their placement. `ui/src/lib/drawings.ts` (pure, renamed from
  `offers.ts`) holds `hasDiagram`, `hasWideWords` and `fullWidth`, the one predicate the margin
  renderers and the place renderers share.
- **Keys.** `d` asks for a drawing of the picked rows, beside `a` and `f`, ignoring key repeat, and
  the pick bar shows Draw beside Ask and Flag. ⌘K lists "Draw commit N" for the commit at the top and
  "Draw the picked rows" while there is a pick. The key sheet lists `d`. Every Draw control is a write
  control, gated while the review has ended or the server is away, and a posted request is announced
  to screen readers ("Asked the agent for a diagram").
- **Not now.** A request on the whole branch (the `plan` anchor), a one-press Draw on a hunk's
  caption, and telling the agent when Mermaid fails to render its reply.

## Offers and state maps

An offer is the agent saying "I can draw this for you". It is neither a concern nor a question, and
it is written in the plan, where the agent has just read the code: `offers: [{ kind, label }]` on a
commit or a unit ref, with kind one of `state-machine`, `sequence`, `diagram`. Accepting one makes a
drawing request (see "Drawings").

- **Ids.** Validation gives each offer `o_` plus 8 hex of sha256 over its unit (empty for a commit
  offer) and its label, so a re-plan that moves the same offer to another commit keeps its id. Two
  offers with the same id are a `bad-offer`. `ProjectedCommit.offers` lists the commit's own first,
  then those of its unit refs with `unit` set. A plan without offers serializes as before and keeps
  its hash.
- **Limits.** `check` refuses more than one offer in a commit (its unit refs' included) and more than
  three in the plan, as `too-many-offers` with the commit, or with `commit: null` for the plan.
- **Accepting.** The page posts a reviewer question with `offer: <id>` through `api/comments`, so
  `watch`, the entry and the report see an ordinary question. The server refuses it with a 400 when
  the id is not in the open plan, or another comment of the same review (this version or a carried
  one) already accepted it, or it was dismissed; a `PUT` cannot change a comment's offer. Deleting
  the accepting comment opens the offer again.
- **Dismissing.** `POST api/offers/<id>/dismiss` (no body) adds it to `dismissedOffers`, emits
  `{ type: "offer-dismissed", offer }`, and is saved in the draft and the review; again is a no-op,
  an accepted offer is a 400 and an unknown one a 404. A swap carries `dismissedOffers` whole, and
  `api/state` sends it, so a later version of the same review never shows either kind as a chip:
  accepted ones are found by `offer` on `comments` and `carried`. A dismissal asks nothing of the
  agent, so it is not news.
- **The agent's line.** For an accepting comment the digest prints the drawing request's line (see
  "Drawings"): `Reviewer asked for a diagram of <path:start-end> (commit N): <label>. Reply with
  follow-me reply <cid> --diagram <file> --map <file>.`, with the place and label read from the plan
  the comment was made on, the range the hunk's tip lines, and `--map` only for a state machine. A reply may be only a diagram: `--body` is optional with
  `--diagram`, and the server takes an empty body only then.
- **State maps.** `Reply.map = { states: { <name>: Loc[] }, transitions?: [{ from, to, event?, at: Loc[] }] }`
  in tip lines ties a stateDiagram to code, so the page can make states clickable and derive their
  coverage from lcov; the agent never states coverage. Every state has at least one place; `at` of a
  transition may be empty. The server (`parseNewReply`) checks the shape, that a map comes with a
  diagram, that transitions name states of the map, and with a `stateDiagram` that every state name
  appears in it as a word. A transition to or from `[*]` is dropped, since the diagram's `[*]` marks
  start and end and the move has no code of its own. `follow-me reply --map` also checks against the tip: every path is a file
  there and every range ends within it, listing every bad entry (`map.states.Idle[1]: …`) at once.
  A place may be written as a ref string, `path:a-b` (no `@`: a map is in tip lines), or as a
  `Loc`; it is stored as a `Loc`. Paths are typed as UTF-8 and stored as git's bytes, like coverage paths. The map lives on the reply,
  so swaps carry it as they carry replies, and `follow-me show <c_…>` prints it one line per state
  and transition.
- **Transition coverage.** The page marks each transition from the run over its `at`: with per-test
  runs a test takes it when that test ran every executable line there, and the edge is green with
  the count of such tests or muted and dashed with ✕ when none does; with an aggregate run only,
  green when every line ran, else muted and dashed, with no test names; grey (Mermaid's own) with no
  lines, no run, or a stale file. Because an edge's tests are those that ran every line of its `at`,
  the skill maps a transition to the line that performs it, never its guard (which every test runs),
  a self-loop to the line only that path runs (its `return`), and a state to the code that runs in
  it, else the line that enters it. Edges are found in Mermaid's SVG by the states nearest their two
  ends, then by label; the transition table, with a Tests column once runs are per test, stays the
  way to every transition. A state's mark is its own border, solid, dashed or dotted, with a badge;
  an edge's badge sits above its label. A run without per-test detail adds "Ask for per-test
  coverage" to the commit's ⋯ menu.
- **Not driven by any one test.** With per-test runs, the page lists sequences from the initial
  state (`[*] -->`, else the map's first state) to a final one (`--> [*]`, or a state nothing
  leaves), up to five transitions with none repeated, each step of which some test takes but no one
  test takes whole; sequences with an untested step are left out, and so is one that only splices
  self-loops into a listed one (an error that stays in its state is the same path). Three show, shortest first, then
  "+N more". Show outlines one on the diagram; Flag as missing test opens a flag box on the commit,
  posted through `api/comments` like any flag.
- **Refs.** An inline code span of the agent's words that is wholly `path:a[-b][@n|@base]`, with a
  letter and a `/` or `.` in the path, points at code (`src/refs.ts`). `follow-me reply` and
  `explain` resolve every one against the open plan and the tip and refuse the body naming each bad
  ref at once, like `--map`. They are stored beside the body as `refs: CodeRef[]`, numbered in order
  of first appearance, each with up to 8 quoted lines, the tip it was resolved on, and where its
  lines sit there: `lines` (tip lines) and `old` (base lines the branch removes). Storing tip lines
  keeps a ref valid across plan versions; once the tip moves the page shows it stale, with the quote.
  `follow-me show` takes the same grammar.
- **Coverage follow-ups.** `follow-me coverage --reset` alone removes coverage.json, and with an lcov
  starts that run from nothing, so a series of `--test` runs does not fold into an old aggregate. A
  test whose `--at` file the branch does not change gets `preview`, up to 8 tip lines from `start`,
  decoded as UTF-8, so the page can peek without a definition lookup.

## Interactive loop

A review is a conversation, so the agent talks to the review server, not to files. The server
holds each hosted session's state in memory and appends everything that happens to an event log;
files stay the durable record written as it goes (`reviews/vN.draft.json`) and at the end.

- **Event log.** `seq` counts from 1 at registration and never repeats. `GET api/events?since=&timeout=`
  long-polls it (default 25 s, at most 60 s) and returns `{ seq, events }` at once when there is news,
  else `{ seq, events: [] }` at the timeout. `GET api/events/stream` serves the same log as
  Server-Sent Events: it replays after `since` (or `Last-Event-ID`), pushes each new event, pings every
  15 s and closes after `ended`. Every mutation emits one event: `comment`, `comment-updated`,
  `comment-deleted`, `reply`, `concern`, `resolved`, `version`, `coverage`, `submitted`, `ended`. `since` beyond the log is a 409,
  because a restarted server restarts the count. `api/state` carries the current `seq`, so a page
  that reads state and then polls from it misses nothing.
- **Agent presence.** Each long poll of `api/events` that actually waits, and each stream opened
  with `agent=1` (the CLI's), counts as a listening agent, and stays counted for 3 s after it ends so
  the next poll bridges the gap. A listener that ends with news calls `POST api/handoff`, which keeps
  the agent counted for 30 s while it wakes and starts the next one; so does a foreground call in a
  harness with no listener. A read that returns at once is not listening, and a stream that
  names neither `agent=1` nor `presence=1` (an older page, curl) is not an agent. `api/state.agent` is `{ listening, since }`. Presence is not an event of the log, so an agent
  reading the log never sees it: only a stream opened with `presence=1`, the page's, gets it, as
  `event: agent` frames without an id, once on connect and on every change.
- **No held flags.** Every comment reaches the agent the moment the page posts it: `watch`, the bare
  entry, the prompt and the report all see it. Older pages send `pending: true`; the parser drops it.
  `POST api/submit` changes no comment and emits one `submitted` event, which tells the listening agent
  the reviewer is done, so the bare entry prints the report.
- **Replies.** `Comment.replies` holds the conversation under a comment, posted to
  `POST api/comments/<cid>/replies` by the agent (`follow-me reply`) or the reviewer. They are
  autosaved and written into the review. A page's `PUT` of a comment never overwrites them.
- **Edit, delete, resolve.** A `PUT` that changes a comment's body stamps `editedAt` (a client's own
  value is ignored); `DELETE` removes the comment with its exclusion and resolution. `POST
  api/resolved { comment, resolved }` marks any thread of the review resolved or open again, of this
  version or an earlier one, emits `resolved`, and the report and hand-off mark the item resolved.
- **Row offsets.** `Anchor.hunk.offsets` lists 0-based, strictly ascending positions in the hunk body
  of the rows a reviewer picked, context rows included, within one hunk. `changes` keeps its meaning
  (the change indices among the picked rows) and is `[]` when only context is picked. The server
  rejects an offset at or beyond the body length with a 400 and leaves the draft as it was; it does not
  check `changes` against the rows. `context.lines` snapshots the picked rows. Prompt, `watch` and the
  report print the file line range (tip numbers, base numbers marked "base side" when a picked row is a
  removal) and quote the hunk as the commit writes it with picked rows marked `>`.
- **Explain.** `Comment.author: "agent"` marks a thread the agent started, with an optional `diagram`.
  `follow-me explain` posts one (plan, commit message or hunk anchor) and `watch` hides it like the
  agent's replies. Such a comment needs no `responses` entry; the report lists it under "Threads you
  started" only once the reviewer has replied.
- **Decision time.** `ConcernDecision.decidedAt` is set by the server on every decision (a client value
  is ignored), saved with the draft and the review, and sent in the `concern` event, so a timeline can be
  ordered after a restart.
- **In-place swap.** `POST api/version { version, hash }` moves the hosted session to a newer frozen
  plan under the same id and URL. The new plan loads first through the same loader as a fresh
  registration, with the lock the server already holds, so a plan that no longer fits changes nothing.
  Then the old version's review is finalized to `reviews/vN.json` (and `vN.md`) if anything was said,
  and the comment set starts empty. The review session goes on: everything said on every version
  swapped in since the page opened is carried onto the new diff (see "One review across versions").
  `api/state.previous` is `{ version, comments, responses }`: the comments of the review before this
  version, finished or still an autosave, and what this plan answered. `api/state.carried` and the
  `version` event's `carried` place the session's earlier comments on the new diff, followed by any
  comment of `previous` the session does not hold (a review that ended before this one began).
  `POST api/comments/<cid>/replies`, `api/resolved` and `api/excluded` take any of those ids;
  replies are saved under `earlierReplies` in this version's draft and review, since the old review
  file is written once, and are merged into `previous` and `carried`.
  `follow-me apply` and the bare entry do the swap when the server hosts the session, writing the
  branch under the server's lock.
- **Validation sees live comments.** `session.priorReview` returns the autosave of an unfinished
  review when it is newer than every finished one, so `check` and `apply` accept responses to comments
  that exist only on the open page.
- **Report.** `renderReport` in `prompt.ts` is the one renderer: reviewer comments and the agent's kept
  concerns by file in diff order and by line, severity in each heading, the hunk quoted as that commit
  writes it, both voices, replies under their comment, questions and their answers last. Undecided and
  dismissed concerns are left out by design (the reviewer keeps a concern on the page, and Submit lists
  the undecided ones with Keep all and Dismiss all), and one closing line names them by id, so the agent
  knows which of its concerns did not reach the report. Items the reviewer excluded close the report
  under a short "Excluded" list. `follow-me report` (`feedback` is its old name), `GET api/report` and the
  `vN.md` written on end all call it. For a review that swapped versions it renders the whole
  session on the open version's diff (see "One review across versions").
- **Concerns and questions.** A plan may carry `concerns` on commits and unit refs; validation derives
  `k_` ids, allows one per unit in each commit (so each slice of a split hunk may carry its own), and the reviewer's decisions live in `Review.concerns`. A comment of
  `kind: "question"` is answered by a response with status `answered` whose `at` points at narration or a
  diagram in the new plan; validation rejects an answer that points at nothing.

## Entry point

The user never types a follow-me command; the agent runs `follow-me` with no command, and each call is
idempotent and returns. It syncs the skill into every detected harness, opens the session (re-extracting
if the tip moved), and then does the first thing that applies: if the review is already hosted, it just
listens (first taking a rewritten draft when the open plan has files that do not parse); if the draft
is invalid, it prints the issues; if there is no plan for
the tip, it writes `prompt.md` and says where; if the plan already has a review, it prints the report;
otherwise it freezes the plan, starts or attaches the server, opens the browser on that first launch
only, checks syntax, writes the split (author mode), and listens. Mode is a split already applied, else whether the
configured `user.email` wrote every commit of the branch (`--author` and `--reviewer` override).

A harness is either woken by a background command or it is not. `wakingAgent` (`src/listen.ts`)
says which: Claude Code with background tasks on, known by `CLAUDECODE` and
`CLAUDE_CODE_SESSION_ID`. There a call returns at once and its `next:` line says to start
`follow-me wait`, or that the listener is running. Elsewhere the entry prints `follow-me is
interactive: keep running it until it prints the report`, listens for up to `--wait` seconds
(default 90, at most 300), and says to run `follow-me` again.

The cursor lives in `cursor.json` beside the session. It holds `seq`, which counts only while the log
is the same one (the hosted session's id and `openedAt`), and `seen`, every comment and reply id
already read. After a restart it reads the new log from 0 and drops what `seen` holds, so renumbered
events are neither replayed nor skipped. The agent's own replies and version swaps are not news.
A `submitted` or `ended` event ends with the report. Every call that prints news or finds none also
names the threads whose last word is the reviewer's, so a replaced agent sees what the last one read
and never answered.

## Listening

Two commands, and only one of them reads.

- `follow-me wait` holds the event stream as the agent (`agent=1`, never `presence=1`) and exits at
  the first unread news, printing what to run. So the page shows it listening for as long as it runs.
  It never writes the cursor, so killing it, losing its output or running two of them loses nothing.
  When the server dies it starts it again, from a short-lived child so the server is nobody's child;
  a server stopped with `server stop` stays stopped. It exits
  after 7100 s, under the 2 h a background Bash command gets, when the harness process named by
  `CLAUDE_PID` is gone, or when `--off` removed the agent's record. News that was already unread when
  it started gets 10 s to be read first, so the agent may start it in the same turn as the call that
  reads. After three listeners in a row that heard nothing, it stops asking to be started again and
  posts `api/rest`, so the page says the agent stopped listening; the next `follow-me` call resumes.
- `follow-me` (`takeNews`) reads under `cursor.lock`, writes the news to stdout, waits for it to
  leave the process, then moves the cursor. Two callers never print the same comment. A kill between
  the write and the cursor repeats that news on the next call; nothing is ever skipped. The holder
  touches the lock every second. A lock whose pid is dead is cleared at once, and one untouched for
  10 s is cleared whoever has that pid now; a caller that waits says so on stderr.

Every command the agent is told to run names the review's repository and branch, shell-quoted
(`cd <repo> && follow-me wait --branch <branch>`), so it works whatever is checked out, and no
listening instruction can start another review. A bare `wait` on a branch with no review listens to
the agent's only one in that repository, and `gone` or `ended` point at `follow-me` or `report` only
when there is a review to resume or read.

A thread answered with `reply --interim` stays on the "no reply yet" line, kept in the session's
`interim.json`, until a reply without it.

Which session listens to which review is one file for each pair, `agents/<session id>.<review>.json`
in the state directory, so two listeners starting together never overwrite each other, with a `.pid`
file per running listener. The skill's frontmatter carries a Stop hook, `follow-me hook`. Claude
Code passes it the session id and `background_tasks`. For each of the session's reviews on the
server it looks for that review's own listener, and answers `decision: block` naming the ones that
have none. It holds once per lapse: not a turn it already held (`stop_hook_active`), and not again
until a listener has run. It is silent for every other session and for subagents.

**Picked up.** The command that hands threads to the agent says so before any model turn: the
listener the moment it sees them, and `follow-me` when it prints them, with `POST api/pickup
{ ids }`. The server keeps the ids in memory, leaves out threads the agent spoke last on, drops an
id when the agent replies or the comment is deleted, and tells pages only, as `event: pickup` frames
of the whole set, once on connect and on every change. `api/state.pickedUp` carries the same. The
thread then reads "Picked up" at the end of its Reply and Resolve row, "agent away" added when
nothing is listening, so its arrival moves nothing. The mark selects its own slice of the store, so
a pickup renders that mark alone. An older server answers 404, which the caller ignores.

Why a background command and not a hook or Monitor: an `asyncRewake` hook does wake an idle session,
but it is not a background task, and T3 Code ends a Claude process two minutes after its turn unless
it has one. Monitor ends every 30 minutes against 2 hours, so a quiet review would cost four times
the wakes. Channels are a research preview that the Agent SDK ignores. See `docs/decisions.tsv`.

## What the agent reads

Everything follow-me prints or writes for the agent costs tokens on every call, so fixed text lives
in the skill, which a harness loads once: "Writing the draft" holds the format, the rules, the
top-down order, the question protocol and the concern guidance, and `porting.md` beside it holds the
posting steps, read only when asked. `prompt.md` keeps session data (draft path, base, tip, check
command, units, open comments) and one line naming that section and the skill file. Anything the agent
already read travels as a ref (`h_`, `c_`, `k_`, `path:line@n`) that `follow-me show` expands, as the
split writes it rather than as the tip does. Each hunk's line names where its rows sit (`tip lines a-b`, or
`base lines a-b` when the tip keeps none) instead of a change count, so `[n]`, a change index from 0,
is not read as a line number; `follow-me show h_…` also leads each row the tip keeps with its tip
line, the number a `path:a-b` ref takes. A comment the agent has not seen keeps a quote of at most
six rows of 160 characters, because without it the agent reads a file, and may read the tip instead of
the commit. `scripts/measure-tokens.ts` drives a whole session on the fixture and on a pinned real
branch and prints bytes and estimated tokens per step; `docs/token-budget.md` has the numbers before
and after each cut and the blind check that the agent's work did not get worse.

## Trailers of the original commits

The split replaces the branch's commits, and their trailers would go with them. `loadDiff` logs the
commits of `base..tip` beside the diff, at most the newest 1,000 and 20,000 characters of each
message. A trailer is what `message-text.ts` reads as one, the same reading a rewrite on the page
keeps. A `git revert`'s "This reverts commit …" is prose by that reading and is not carried. A
branch with no trailer is only logged; nothing of it is compared.

**Which commits still count.** `originals.ts` follows each commit's files through later renames and
keeps only commits with code left in the diff: not one whose paths it no longer has, nor one whose
every hunk a later commit reversed or removed exactly. Lines rewritten any other way, as by a
formatter, still count, so no credit is dropped on a guess. A merge is read against its first
parent.

**What it reads, and no more.** Hunks can only take a credit away from a commit with trailers, so
they are asked of those commits and of later ones that change a path they hold. The server reads
this when it opens or swaps a plan, so there is a ceiling: a commit that changes files over 2 MB,
before and after counted together, is not read, nor is any once 48 MB have been. git compares about
100 MB a second when a file is rewritten whole, which keeps this under a second, and even counting
the lines (`--numstat`) means comparing, so the sizes of the objects decide. A commit not read
counts as having code, the same answer as for any doubt. Hunks are looked up by their text, so the
work grows with their lines and not with the square of their number.

**Read in one pass.** Every message is a stranger's text, and the server reads it on its own thread.
A list of references is split at spaces and commas and each piece matched alone; a pattern that
repeats another can take exponential time on a line ending in words, and did until 0.19.0.

**Told to the planner.** `prompt.md` lists what those commits carried: a trailer on every one of them
once, the rest with the commits that have them and their files, commits with the same trailers
together. The section stops at about 6,000 characters, lists as many trailers of a long entry as fit,
and says what it left out; a value cut at 300 characters says so, and its copy counts. It never
sends the agent to the raw messages. After the branch moves it lists what the draft lacks, but not
what the last plan had already dropped, which the reader may have taken out. The skill says each
trailer goes on every new commit holding that original's code. The text is the branch's, so every
piece is a quoted JSON string, with whatever does not show spelled out, and the section says it is
data.

**Named when missing.** `check` and `apply` warn of every original trailer that no new message holds
as a trailer, with the commits it came from, and the Commit dialog lists the same from the messages
it is about to write, after the questions the reader must answer. "Fixes #12" and "fixes: #12" are
one, as is an address in another case. It is never a refusal: dropping one can be right. A plan made
before this warns like any other. Both stop after the first few (20 printed, 50 on the page) and give
the count.

**Change-Id.** Gerrit takes commits with one Change-Id for one change, so it is never copied. The
skill puts it on the one new commit with most of that original's code, which Gerrit then updates, and
no commit gets two; the others get their own from its hook. `check` warns when two new commits share
one and when one message has two.

**The naive plan** knows which commit changed each file, so it carries the trailers itself.

## Reconnect

A server can die under an open page and a listening agent. The page autosaves every comment, reply and
decision to `reviews/vN.draft.json`, so the draft is the source of truth. When `follow-me` or `watch`
finds the session's lock naming the pid in `server.json` and that pid dead, it starts a detached server
on the recorded port, registers the latest plan again (the loader takes over the stale lock and reads
the draft) and prints that the server restarted: comments and replies are kept, while a Submit,
resolve or edit not yet read is not announced again. A new session's log begins with a replay:
one `comment` event per saved comment (without its replies) and one `reply` event per reply, ordered by
`createdAt`, so `api/events?since=0` and the stream rebuild the conversation. The same port keeps the
page's origin, so it reconnects on its own; when another program holds the port the server takes a free
one and the CLI prints the new URL and says the page must be reopened. A pid that is alive but does not
answer is left alone, since its lock cannot be taken.

## Live update after a code change

When the branch moves other than by commits on top of a working draft (see "The live working draft"),
as after a rebase, a merge or `follow-me extract`, the next `follow-me` carries the plan over:

1. `openFresh` re-extracts into the same session: new anchor and diff, plans and reviews kept.
2. `sinceLastPlan` loads the latest plan's own diff from its `base` and `tip` and runs
   `evolvePlan(oldPlan, oldDiff, newDiff)` (`src/evolve.ts`, pure). Unit ids hash path and hunk
   body, so a surviving id is the same hunk: every ref to it stays where it was, refs to vanished
   units are dropped, a commit left with none is dropped, responses start empty. It returns the
   draft, the vanished units with the old commits that took them, and the added units.
3. If `draft.json` is not already for this tip, the carried draft is written. While it does not
   validate, `prompt.md` is the short re-plan form: vanished units with their old commit, new units
   with their bodies, unchanged units one line each with their commit in the draft, and every open
   comment by id, quoted (at most six rows) only when the hunk it was on changed; and
   the entry prints `next: assign the new units in draft.json, then run follow-me again`.
4. Once it validates (at once when nothing vanished or appeared), the entry freezes it, swaps the
   open page with `api/version`, then checks syntax and applies under the server's lock (a walk
   writes nothing), and
   prints `swapped the open page to plan v<N+1>; carried M comments, K changed` and where each
   changed thread now points. The agent then answers with `follow-me reply <id>`.

Every step reads only what is on disk and in git, so a repeated or interrupted call converges.

The loader computes `carried` with `carryComments(previous.comments, oldUnits, newUnits)`, one
entry per comment of `previous`, in order:
`{ comment, unit: UnitId | null, offsets: number[] | null, changed, path, newLine: number | null }`.
A unit still in the new diff keeps its id and offsets, `changed: false`. A vanished one is replaced
by the hunk of the same path whose tip lines cover, or come closest to, the comment's old tip line,
with `changed: true` and no offsets; `newLine` is the nearest row with the same text, else the old
line clamped into that hunk. Nothing left on the path gives `unit: null`. Comments not on a hunk
carry with `unit: null, changed: false`. When the old commits are gone from the repo, vanished
comments carry to the first unit on their path with `newLine: null`.

## One review across versions

The reviewer answers the code writer once, at the end, so one review is everything said while the
page stayed open, whatever versions were swapped in. At each swap the server carries (`carrySession`
in `src/evolve.ts`) what the session already carried, moved again from its place on the old diff,
plus the comments said on the old version. A placement that changed stays changed; a kept unit
keeps it in place (its line shifts with the hunk), a vanished one moves to the nearest hunk of the
path by its last line, and a path with no hunks left leaves it on no unit: the code is gone.
`since` records the last version whose code it still matched. Kept concerns the next plan no
longer has are carried the same way with their decision (`carryConcerns`); decisions on concerns
the next plan still has, resolutions and exclusions move into the new view as they are.

On disk the session lives beside the open version, with nothing copied: `reviews/vN.draft.json`
and then `reviews/vN.json` hold `carried`, one `{ version, comment, since, unit, offsets, changed,
path, newLine }` per earlier comment (the comment itself stays in `reviews/v<version>.json`, its
later replies in the `earlierReplies` of the versions after it), and `carriedConcerns`, each
concern whole with its decision, since no review file holds it. `carried` present, even empty,
means this version continues a review. The swap writes the new draft at once, so a restarted
server's loader reads `carried` back (`sessionComments` in `src/session.ts`) and the session goes
on; `follow-me report` reads a finished `vN.json` the same way. Older review files have no
`carried` and read as reviews that began on their own version.

The report folds the session in before rendering: an unchanged comment keeps its rows (its commit
is the one that now takes its hunk), a changed one points at the row of its carried line, or at
its hunk when it has none, and is labelled "the code changed after v<since>"; a gone one is listed
under its path as "the code is gone after v<since>" with the rows it quoted; message and plan
comments stay as they are. Each id appears once.

## Text and bytes

Git's output is read as latin1, one character a byte, so paths and file contents keep every byte
through plans, comments, the draft and the commits written back. They are read as UTF-8 only where
text is shown, by `src/text.ts`, which the CLI, the server and the page all use. What the page sends
back is what it was given, never the text it shows. A file that is not UTF-8 reads as latin1. Each
string is read once: a definition preview as it arrives, since a ref's quote and a test's preview
already come as text. The syntax checker is the exception, and decodes as node loads a source file.

## Hand-off

follow-me never holds a forge token, so the end of a review is a hand-off, not a post. The reviewer
decides what leaves: `Review.excluded` lists the comment and concern ids to keep out
(`POST api/excluded { comment | concern, excluded }`, autosaved, written into the review and sent in
`api/state`). `follow-me report --json` (and `GET api/report?format=json`) prints every item as
`{ id, path, oldPath, newLine, oldLine, startNewLine, startOldLine, severity, kind, body, thread,
resolved, excluded }` in file order, plus `changed: { since, gone }` on an item said on an earlier
version whose code changed after v`since` (or is gone, with no lines), and `covered` on a flag or
concern over added rows when a test run still fits its file. `id` names the comment or
concern, so the page toggles a carried item like any other. Line numbers are the original branch's: the tip's for an added or context
row, the base's for a removed one, computed from the hunk and the projected commit as the quoting code
does. The split's last tree equals the tip, so the numbers are the ones a merge request shows for the
same base. The agent, not follow-me, then posts the non-excluded items with `glab` or `gh`, after
checking that the merge request head is the tip (see `skills/follow-me/porting.md`).

The page's hand-off sits on the same text column, with copy, report.json and the command beside it.
Ending the review leaves it read only, titled as handed back. The page reads the report the moment
the review ends, whichever page is showing, so it outlasts the server.

## Commit messages

On the reader's own branch a message is part of the draft. The reader edits it in place or asks the
agent for three versions, and git sees neither until Commit.

**Kept edits.** `.follow-me/<slug>/messages.json` (`follow-me/messages@1`) holds the plan version it
is numbered by, and per edit `{ commit, was, now, files }`. The review server alone writes it, so it
outlasts a plan swap, a finished review and a restart. `POST /api/messages` takes `was`, what the
reader was looking at, and refuses another with 409. The server lays the kept messages over the plan
and the draft wherever they are read, so the report, the agent and the page say the same.

**Which commit.** Within a plan version an edit stays with its commit's number, which saves do not
change. A write that names a commit by its number names the version too, and another is refused. Each
new plan moves an edit once. A Commit knows which commit each new one is, renamed files and all. Any
other plan is followed by `carried` in `message-text.ts`: the commit with the same code, else the
same words over some of that code, else mostly the same code, else the one commit of its title on
each side over the same files, since a changed context line renames a whole hunk. Words alone never
place an edit, and each pair must be the other's one best, so a tie places nothing. It also never lands on a commit with
none of the files it was written for, however many plans it has moved through. An edit with no commit
is shown with its words until the reader discards it, and one the plan already says is dropped.

**A plan the page never saw.** A finish killed before the page moved, or an `apply` with no server,
leaves a newer plan of the same commits. The restored server loads the plan it was showing and swaps
to the newest as it would have, so the open review goes with it. When the CLI that asks holds the
session's lock, the restore is refused, so the old plan is opened under that lock first. When the finish had moved the
branch, the newest plan is loaded as it is, and an edit whose words it newly says is dropped.

**Words in the browser.** An open editor's text is stored in `localStorage` on every keystroke, with
the plan version and commit number it is on, and so are the steps `z` takes back and `Shift+Z` puts
back. Each tab's editors are its own, marked by a Web Lock the tab holds while it is open. A tab
opened later takes over the words of tabs that have gone, and leaves those of open ones.

**Drawn apart.** Editors and sheets of versions are drawn once, in the column the commits are in, and
laid over their commit by position. A new plan only moves them, by the server's table of moves, so
the caret, selection, focus and a half-composed character are never touched. An editor whose commit
is gone stays where it was, says so, and can be copied from.

**Commit.** `finish.ts` writes the kept messages into the next plan by the commit's place on the
page, and `FinishRequest.messages` (the edits' revision) refuses a message changed since the dialog
opened. With no file changed the branch gets no commit: the plan is frozen again with the new
messages, the page swaps to it and only the split is rewritten. A clean tree sends the page no draft,
so it asks with `content: 0`, which is accepted only when the tree is clean.

**Requests.** A rewrite is an `AgentRequest`: an id, a `kind` and a `target`, so code actions can
be further kinds. `POST /api/requests` puts a `request` event in the log, which wakes the listener,
and the agent's line carries the message and the command. `follow-me suggest <id> --as shorter` sends
one version as plain text, and `--fail` says why one cannot be written. It is plain text because
Claude Code stops to ask about a command holding JSON.

**What a version may be.** The server checks every version on its own: plain text, a title of at
most 72 characters, a blank line, a body of at most 2,000, no code blocks, images or HTML, and not
the message as it stands. It puts back the message's footer (git's trailers, a cherry-pick line, a
breaking change note, lines that close an issue), the paragraph saying what it reverts, a tracker key
or conventional type in front of the title, and any issue number or address the version dropped. Of
the agent's own lines it cuts only those whose key git or a forge writes, so "Trade-off:" stays, and
after "Fix:", "Ref:" or "Cc:" only a reference or a person. In the reader's own message a paragraph
shaped as trailers throughout, with one key it knows, is a footer.

Requests live in the server's memory, at most five: a restart, a cancel or a changed message drops
one, and a late `suggest` is told so. The page learns of edits and requests from a named `messages`
frame.

**On the page.** The editor and the versions lie over the commit, out of the page's flow, so
opening, arriving, flipping and dropping move nothing. The versions are as tall as the one shown, up
to half the window, with tabs and buttons that stay put, and `h` folds them to the tab row to read
the code underneath. On a phone they open folded until the first version arrives. A kept message of another length is held to the old one's height, with a way to
show all of it, first on a phone's line, until the commit leaves the screen. A click on the words
opens the editor with the cursor there.

**Not there.** A walk of someone else's branch has no messages of the reader's to change, so the
page offers neither and the server refuses both.

## The live working draft

During a review of the author's own branch the page shows the working tree: a save appears in the
commit it belongs to, marked as draft, with no commit, plan or check first. The reader turns the draft
into commits from the page ("Finishing", below).

**Why a plan has to store lines.** git's diff of base and tip cannot always say what the page shows.
Take base `A B C D`, where commit 1 deletes B, commit 2 deletes C, and both lines are then put back
after D. The page shows `A C D`, then `A D B C`, but git's diff is `A +D B C -D` and no assignment of
its two change lines gives `A C D`. So a `follow-me/plan@2` file carries its own hunks for the files a
draft has touched. Loading takes git's diff, replaces those files' hunks, and applies the two checks
`diff.ts` makes of git's own: every context and `-` line equals the base blob, and applying everything
gives the tip. A plan with no such file stays `plan@1` with the same hash.

**Rows and ownership.** A file is a list of rows: a line, context or `-` or `+`, the commit that makes
the change, and an id. A save is a line diff from the planned tip to the file on disk, folded into the
rows. A surviving line keeps its commit. A changed line that commit k added is changed in commit k.
Replaced lines keep their owners one for one when the counts match, else the replacement goes to the
latest commit it replaces. A new line goes to the commit of the line above, else below, else the last
commit that touches the file. A line with none of those is in no commit yet. A `-` and `+` of one
commit that now say the same thing cancel.

**Identity.** Unit ids stay a hash of the hunk body, so a surviving id still means identical rows.
Lines and commits carry ids of their own that last across edits: `o<n>` is base line n, an added line
keeps its id while it is edited in place, and a commit keeps its id when its title changes.

**Draft mode.** Edits empty commits and merge hunks that each carry a concern. `validatePlan` allows
both for a draft view, and never applies the one-concern-per-unit limit to a plan follow-me derived.

**Untrusted input.** Working tree bytes are data: a file over 1 MB or 20,000 lines, or with a NUL
byte, is shown by name only, and stored rows are parsed with limits and checked against the blobs.

Contracts: `docs/architecture.mmd` (CLI and server) and `docs/architecture-ui.mmd` (page), both linted
by `npm run arch`.

**Reading the tree.** `live.ts` watches while a page is open on the author's own branch and hands the
changed paths to one worker thread, `live-worker.ts`. Events are only hints: they are grouped (60 ms of
quiet, 250 ms at most) and each file is read again. macOS and Windows watch the whole tree and sweep
every 30 s; elsewhere a sweep every 3 s finds changes. A file whose stat data matches the index, and
whose index blob is the tip's, is unchanged without being read. Any other is hashed and compared with
the blob id in the tip's tree, so no git command compares the working tree and no clean filter runs.
Only a path in the index is ever read. Files git is told to skip (sparse checkout, assume-unchanged)
are left alone. A file is opened so that no link is followed on the way to it: `O_NOFOLLOW_ANY` on
macOS, and on Linux by checking where the open file is. It is read only if it is a plain file.

Some files show by name only: untracked ones, including a path taken out of the index while the tip
still has it; links, pipes, binary and large files; files under a git filter; files named like secrets;
and changes no line can carry, such as an empty file. A changed executable bit is named too. A file
that cannot be read or placed is named, and the others go on. The draft pauses on another branch,
during a merge or rebase, and when the branch was rewritten. A job past 30 s is dropped with its
worker and the draft pauses.

**What a page gets.** A named `draft` event on page streams only, outside the event log, and `draft`
in `api/state`: the changed files as units of the draft's diff, with which commit takes which lines,
what each commit says, and the names. `rev` and `prevRev` let a page see a gap. The rows are saved in
`reviews/vN.view.json` so line ids and placements outlast a restart.

**On the page.** The draft is laid over the plan in one place (`ui/src/lib/draft.ts`), and whatever a
save did not touch stays the same object, so a one-line save renders one hunk. A save of many files is
drawn a few files at a time, those on screen first. A saved row has a dotted
edge and flashes once; its file and the header say there is a draft. Lines in no commit, and the names
of files that are not shown, sit in "Not in a commit yet". The page never scrolls by itself: it holds
what is on screen where it is, and offers a button to a change that landed out of view. A half-typed
box keeps its words, caret and focus when its row moves or goes.

**Comments.** A hunk's id changes with its lines, so a comment also keeps the ids of its rows and of
those around them. The server finds them again after each save, says the code changed when a row was
edited or removed, and moves a comment whose lines are all gone to the nearest row. `show`, `report`,
`explain` and the listener read the same draft, so they name the lines the page shows. An agent's
reference to tip lines carries their row ids too, and reads as stale once those lines change.

**Across a swap.** A new plan numbers its added lines from the start, so a name from the old one would
point at another line. When a version loads, what was last shown is written to `reviews/vN.from.json`,
and the new plan's rows take their names from it: a line keeps its name when its words occur once, or
when the lines on both sides kept theirs. Nothing else is matched. A box whose line cannot be found
moves to the foot of the screen with its words, and lines that changed commit are said there too.

**Restarts.** The server keeps `sessions.json` beside `server.json` while it runs. After a crash the
next server answers `503 starting` for those sessions until each is loaded, never 404, and tries no
load before it owns the record. A deliberate stop removes the list.

**Upgrades.** The server reports its version. A newer CLI that finds an older one lists its sessions,
stops it, writes that list and starts its own on the same port, under `upgrade.lock` so that no other
call starts a server without the list meanwhile. A newer server is left running.

**Finishing.** `POST /api/finish` carries what the reader answered and the number of the draft they
read, which changes with every change of files, names or commits. The page sends the number it had
when the dialog opened. `finish.ts` runs it in the server: the tree is read once more into a copy of
the draft that nothing changes afterwards, and another number refuses. Everything after is held
against that copy, never against the disk. The files the page shows are staged into an index of
their own on top of the branch's head, `pre-commit` and the message hooks run on it, and a commit that
a hook rewrote is refused. The new commit is then held against the page: it differs from the planned
tip only where the page shows, each drafted file has the page's bytes, and each file taken by name
looks as it did. `draftPlan` builds the next plan from the rows, loose lines where the reader said,
and every commit's content is read off that plan and compared with the rows. New parse errors refuse.

**Moving the branch.** `index.lock` is held, as git holds it, so no checkout or merge can run. Under
the lock the branch, its head and any operation under way are checked again, the next index is made
beside the real one, the ref moves by compare and swap and the index is renamed into place. A note in
the finish's folder in the git folder says what was moving: the next follow-me completes or undoes a
move whose process died, and clears the folder. A `post-commit` hook that only rewords the commit is
kept; one that changes its content has the commit taken back.

Only then does the page swap and the split get written. A failure here says the branch has the commit,
and `POST /api/split` writes the split alone.

Committing needs git 2.36 for `git hook run`. It is refused when the branch holds commits by someone
else since the review began, because the split is written under one name.

An agent that commits anyway, from habit or an older skill, changes nothing on the page. While a draft
is open, plain commits on top of the reviewed tip leave the session where it is, and finishing then
adds only what the head lacks, or nothing. A rebase or a merge is no plain commit and re-plans as
before. The branch keeps one commit per finish; rewriting it to match the split is not done.
