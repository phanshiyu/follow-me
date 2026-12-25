import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  describeSigning,
  finishPlan,
  interrupted,
  markDone,
  markRunning,
  marks,
  type SplitTarget,
  underway,
  writeSplit,
} from "./checks.ts";
import { mapOffTip, parseStateMap } from "./comments.ts";
import {
  changedBranchesTaken,
  changedLines,
  LcovError,
  type NamedTest,
  PREVIEW_LINES,
  parseLcov,
  parseLocArg,
  recordRun,
  runOf,
  tipPlacer,
  totalOf,
} from "./coverage.ts";
import { definitionIndex, isIdentifier } from "./definition.ts";
import { DiffParseError, formatUnitRef, isRepoPath, isUnitId, splitLines } from "./diff.ts";
import {
  BranchRefusedError,
  blobsAt,
  GitError,
  isOwnWork,
  pathsAt,
  pathsChanged,
  type SignMode,
  signing,
} from "./git.ts";
import {
  currentServer,
  draftShown,
  fetchCarried,
  fetchComments,
  fetchReport,
  fetchRequests,
  fetchUnanswered,
  fetchWaitingDrawings,
  findServer,
  followEvents,
  idleMs,
  listSessions,
  openBrowser,
  packageVersion,
  pollEvents,
  portFallbackMessage,
  postChecks,
  postComment,
  postCoverage,
  postHandoff,
  postPickup,
  postReply,
  postSuggestion,
  probeHealth,
  readServerRecord,
  registerWith,
  type Started,
  sessionUrl,
  spawnDetached,
  startOrAttach,
  stateDir,
  stillHosted,
  stopServer,
  swapVersion,
} from "./host.ts";
import {
  findSkillDir,
  InstallError,
  runInstall,
  runUninstall,
  type SkillTargets,
  syncSkills,
} from "./install.ts";
import { LinkedPathError, refuseLinks, refuseStateLinks } from "./links.ts";
import {
  awaitNews,
  commandFor,
  commandOn,
  countQuiet,
  forgetAgent,
  guardStop,
  type Heard,
  hasNews,
  isListening,
  isNews,
  markListening,
  markOwed,
  type Open,
  owedIn,
  type Place,
  POLL_MS,
  readCursor,
  readLog,
  rememberReview,
  reviewsOfAgent,
  shellWord,
  startListener,
  takeNews,
  threadsOf,
  wakingAgent,
} from "./listen.ts";
import { isSuggestionKey, quoted, SUGGESTION_KEYS } from "./message-text.ts";
import { naiveDraft } from "./naive.ts";
import {
  isCommentId,
  isConcernId,
  OFFERS_PER_COMMIT,
  OFFERS_PER_PLAN,
  serializePlanFile,
  type ValidPlan,
  validatePlan,
} from "./plan.ts";
import {
  type Changes,
  type PromptInput,
  renderEvents,
  renderPrompt,
  renderReport,
  renderShownComment,
  renderShownConcern,
  renderShownDefinitions,
  renderShownUnit,
  reportItems,
} from "./prompt.ts";
import { parseRefText, refsIn, repoPathOfTyped, resolveRefs } from "./refs.ts";
import { type Registration, RegistrationError, sessionIdOf } from "./server.ts";
import {
  BranchMovedError,
  branchOfSession,
  cleanSessions,
  coverageAt,
  diffOfPlan,
  extractSession,
  type HeldLock,
  type LockState,
  latestPlanReviewed,
  MissingDraftError,
  NotARepositoryError,
  openSession,
  openSessionAt,
  type Session,
  SessionFileError,
  SessionLockedError,
  type StoredReview,
  sessionComments,
  sessionDirOf,
  shownPlan,
  sinceLastPlan,
} from "./session.ts";
import { idsOfUnit, rowsAround } from "./shown.ts";
import { checkSyntax, type SyntaxReport } from "./syntax.ts";
import { asText } from "./text.ts";
import type {
  Checks,
  CodeRef,
  Comment,
  Diff,
  HostedSummary,
  Loc,
  PlanIssue,
  PlanVersion,
  PlanWarning,
  ProjectedCommit,
  RepoPath,
  Review,
  ReviewMode,
  ServerEvent,
  StateMap,
  Unit,
  UnitId,
} from "./types.ts";

class UsageError extends Error {
  override readonly name = "UsageError";
}

/** `--help` or `-h` anywhere a command reads its options; main prints that command's usage. */
class HelpRequested extends Error {
  override readonly name = "HelpRequested";
}

/** A test run follow-me will not record, with the reason the agent can act on. */
class CoverageError extends Error {
  override readonly name = "CoverageError";
}

const SHORT_USAGE = `usage: follow-me [--wait <seconds>] [--branch <name>]

The user reads your branch in a local page, in order, and has the last word before it ships.

Run follow-me with no command. Each call does the next thing that is missing and returns: it
writes the prompt for you to answer, reports what is wrong with your draft, opens the review for
the user, then prints what they flagged or asked. It is interactive: do what its "next:" line
says until it prints the report.

In Claude Code a call returns at once, and you run \`follow-me wait\` as a background command,
which ends when the user says something. Elsewhere a call listens for up to --wait seconds
(default 90, at most 300, 0 for none), so run it again each time.

Other commands:
  wait [--timeout <seconds>]                wait in the background until the user says something;
                                            reads nothing. --off stops listening
  reply <commentId> --body <text> [--diagram <file> [--map <file>]] [--interim]
                                            answer under a comment on the page; the diagram is
                                            Mermaid source, the map JSON tying its states to
                                            tip lines. --interim says the rest is still to come
  suggest <requestId> --as <version> [file] answer a rewrite of a commit message the reader asked
                                            for with one version, from the file or stdin
  explain [--commit <n>] [--unit <id>] [--lines <a-b>] --body <text> [--diagram <file>]
                                            start a thread on the page without being asked
  show <h_…|c_…|k_…|path:a[-b][@n|@base]|name>
                                            print a unit, a comment's thread, a concern, the
                                            lines around path:a-b in commit n, or where a name
                                            is defined, instead of reading files
  report [--json] [--markdown]              print the report of the latest review; --json lists
                                            the items to post to a merge request
  coverage <lcov> [--test <id> [--at <path:line>]] [--reset]
                                            record a test run taken at the tip for the page;
                                            --at is where the test is declared; --reset alone
                                            clears it before per-test runs

help --all lists every command.`;

const USAGE = `usage: follow-me <command> [options]

follow-me with no command is the entry point; see \`follow-me help\`. The commands below are what it
runs, for when you want one step by hand.

Split your own branch:
  split [--base <ref>] [--branch <name>] [--no-open]
                                            extract, apply your agent's draft and open the
                                            review in one go; without a valid draft it writes
                                            the prompt for your agent and stops
  extract [--base <ref>] [--branch <name>]  anchor a session and list the units
  prompt [--walk] [--branch <name>]         print the planner prompt; your coding agent
                                            writes draft.json from it
  plan --naive [--branch <name>]            no agent: one "wip: <path>" commit per touched
                                            file, in diff order
  check [path] [--branch <name>] [--syntax "<cmd {file}>"]
                                            validate draft.json or the given plan file, and
                                            check that every file each commit writes parses;
                                            --syntax runs <cmd> on every text file instead of
                                            the checker for its extension
  apply [--name <branch>] [--force] [--sign|--no-sign] [--syntax "<cmd {file}>"]
        [--allow-syntax-errors]             write the draft as commits on <branch>-split or
                                            --name; never on <branch> or a checked-out branch;
                                            refuses a commit with a file that does not parse
                                            unless --allow-syntax-errors
  review [--base <ref>] [--branch <name>] [--port <n>] [--detach] [--no-open]
         [--wait [--timeout <seconds>]]     open the review, commit by commit; --wait returns
                                            only once the review ends. After apply it reviews
                                            your split; otherwise it plans for a reader and
                                            reviews the code, applying nothing
  status                                    show the session's plans, reviews, lock and the
                                            branch apply writes

Interactive loop (while the review page is open):
  wait [--branch <name>] [--timeout <seconds>] [--off]
                                            exit as soon as the reviewer has done something no
                                            follow-me call has printed, or after 7100s; it prints
                                            what to run and reads nothing, so killing it loses
                                            nothing. It restarts a server that died. Run it as a
                                            background command. After three in a row hear nothing
                                            it says to start no other. --off stops listening for
                                            this agent session
  hook                                      the Stop hook the skill carries for Claude Code:
                                            reads the hook's JSON on stdin and holds the turn
                                            once when an open review has no listener
  watch [--since <seq>] [--timeout <seconds>] [--json] [--follow]
                                            wait for the reviewer to comment, ask or decide and
                                            print it; exits 0 with news, 2 on timeout, and
                                            reports the end of the review. Your own replies are
                                            left out. --follow streams every event until the
                                            review ends instead of stopping at the first
  reply <commentId> --body <text> [--diagram <file> [--map <file>]]
                                            answer under a comment on the page; the diagram is
                                            Mermaid source, the map JSON tying its states to
                                            tip lines. \`path:a-b[@n]\` in backticks in the body
                                            points at code, and is refused if it does not exist.
                                            --interim says the full answer is still to come, so
                                            the thread stays in the reminders
  explain [--commit <n>] [--unit <id>] [--lines <a-b>] --body <text> [--diagram <file>]
                                            start a thread on the page without being asked;
                                            --lines are change lines of the unit, commits count
                                            from 1; with no target it is about the whole plan.
                                            watch leaves these out like your replies
  show <h_…|c_…|k_…|path:a[-b][@n|@base]|name> [--branch <name>]
                                            print a unit with the commits that take it, a
                                            comment with its rows and thread, a concern with its
                                            lines, the lines around path:a-b at the tip, in
                                            commit n of the plan, or in the base, or each place
                                            a name is defined at the tip with the commit it
                                            lands in
  report [--json] [--markdown] [--branch <name>]
                                            print the report of the open review, or of the last
                                            one that ended. Markdown lists issues by file and
                                            line in both voices, then questions with answers;
                                            --json lists the items to post to a merge request
                                            (path, lines, severity, body, thread, excluded)
  coverage <lcov> [--test <id> [--at <path:line>]] [--reset] [--branch <name>]
                                            record the lcov of a test run at the branch tip;
                                            refuses when a covered file in the working tree
                                            differs from the tip. A plain run replaces the last;
                                            --test runs add one test each, --at is the line
                                            where that test is declared.
                                            --reset starts fresh; alone it clears the last run
  apply, while the page is open, swaps it to the new plan version in place, same URL.

Old names, still working:
  walk                                      is review; prints one line saying so
  feedback [--walk]                         is report; prints one line saying so

Review server:
  server status                             show the review server and the sessions it hosts
  server stop                               stop the review server; drafts are kept

Setup:
  install [--harness <ids>|--all] [--project] [--dry-run]
                                            copy the skill into coding agents' skill dirs
  install --list                            show each harness, its skill dirs and docs
  uninstall [--harness <ids>|--all] [--project] [--dry-run]
                                            remove the skill files install writes
  upgrade [--harness <ids>|--all] [--project] [--dry-run]
                                            update the package with npm, then refresh the
                                            installed skill copies
  clean [--all] [--dry-run]                 remove sessions of deleted branches, finished
                                            review drafts and leftovers of dead processes;
                                            --all removes .follow-me/ entirely
  --version                                 print the version
  help                                      print this

--walk writes the prompt for a reviewer: a story with notes instead of a split.
review shares one server per user: a running one hosts the session and the command
prints its URL; otherwise the command serves until its review ends, or with --detach starts the
server in the background. --port taken by another program falls back to a free port.
--force lets apply move a branch follow-me did not create; it never allows <branch> itself.
apply signs the commits when your git config signs commits (commit.gpgsign, gpg.format);
--sign signs them anyway and --no-sign never signs.`;

type Args = {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly flags: ReadonlySet<string>;
};

function parseArgs(
  argv: readonly string[],
  spec: { readonly values?: readonly string[]; readonly flags?: readonly string[] },
): Args {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") throw new HelpRequested();
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = arg.slice(2, eq === -1 ? undefined : eq);
    if (spec.values?.includes(name)) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined || value === "") throw new UsageError(`--${name} needs a value`);
      values.set(name, value);
    } else if (spec.flags?.includes(name) && eq === -1) flags.add(name);
    else throw new UsageError(`unknown option ${arg}`);
  }
  return { positionals, values, flags };
}

/**
 * The usage of one command, read from its entries in USAGE: the synopsis, then what it does.
 * Null for a command USAGE does not list.
 */
function usageOf(command: string): string | null {
  const blocks: string[][] = [];
  let block: string[] | null = null;
  for (const line of USAGE.split("\n")) {
    if (line.startsWith(`  ${command} `) || line === `  ${command}`) {
      block = [line];
      blocks.push(block);
    } else if (block !== null && line.startsWith("    ")) block.push(line);
    else block = null;
  }
  if (blocks.length === 0) return null;
  return blocks
    .map((lines) => {
      const synopsis: string[] = [];
      const what: string[] = [];
      for (const line of lines) {
        const [left = "", right = ""] = line.trim().split(/\s{3,}/, 2);
        if (/^\s{20,}/.test(line)) what.push(left);
        else {
          synopsis.push(left);
          if (right !== "") what.push(right);
        }
      }
      return [`usage: follow-me ${synopsis.join(" ")}`, ...what.map((w) => `  ${w}`)].join("\n");
    })
    .join("\n");
}

function say(line = ""): void {
  process.stdout.write(`${line}\n`);
}

/** The step that follows; every command that moves the flow forward ends with one. */
function next(step: string): void {
  say(`next: ${step}`);
}

function short(sha: string): string {
  return sha.slice(0, 12);
}

function lines(unit: UnitId, changes: readonly number[]): string {
  return formatUnitRef({ unit, select: { kind: "lines", changes } });
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function describeFile(diff: Diff, units: readonly Unit[]): { status: string; what: string } {
  const parts: string[] = [];
  let status = "M";
  const hunks = units.flatMap((u) => (u.kind === "hunk" ? [u] : []));
  if (hunks.length > 0) {
    const changes = hunks.reduce((n, h) => n + h.changeCount, 0);
    parts.push(`${plural(hunks.length, "hunk")}, ${plural(changes, "change line")}`);
  }
  for (const u of units) {
    if (u.kind === "mode") parts.push(`mode ${u.from} -> ${u.to}`);
    if (u.kind === "file") {
      parts.push(u.reason);
      status =
        u.reason === "typechange" ? "T" : u.before === null ? "A" : u.after === null ? "D" : "M";
    }
  }
  const text = units[0] && diff.textFiles.get(units[0].path);
  if (text) status = text.base === null ? "A" : text.tip === null ? "D" : "M";
  return { status, what: parts.join(", ") };
}

function unitsByPath(diff: Diff): Map<RepoPath, Unit[]> {
  const byPath = new Map<RepoPath, Unit[]>();
  for (const unit of diff.units.values()) {
    byPath.set(unit.path, [...(byPath.get(unit.path) ?? []), unit]);
  }
  return byPath;
}

function headline(session: Session): string {
  const { anchor, diff } = session;
  const files = unitsByPath(diff).size;
  return `${anchor.branch} ${short(anchor.tip)} onto ${anchor.baseRef} ${short(anchor.base)}: ${plural(files, "file")}, ${plural(diff.units.size, "unit")}`;
}

function summarize(session: Session, cwd: string): void {
  const { diff } = session;
  const byPath = unitsByPath(diff);
  say(headline(session));
  const width = Math.max(0, ...[...byPath.keys()].map((p) => asText(p).length));
  for (const [path, units] of byPath) {
    const { status, what } = describeFile(diff, units);
    say(`  ${status} ${asText(path).padEnd(width)}  ${what}`);
  }
  say(`session ${relative(cwd, session.dir) || "."}`);
}

/** Commits are numbered from 1 in everything the agent reads; issues carry 0-based indices. */
function commitName(k: number): string {
  return `commit ${k + 1}`;
}

/** A JSON path into the draft with its commit named from 1: `$.commits[2].units[0]` reads `commit 3, units[0]`. */
function jsonPlace(at: string): string {
  const m = /^\$\.commits\[(\d+)\]\.?(.*)$/.exec(at);
  if (m === null) return at;
  const [, k = "0", rest = ""] = m;
  return rest === "" ? commitName(Number(k)) : `${commitName(Number(k))}, ${rest}`;
}

function formatIssue(issue: PlanIssue): string {
  switch (issue.kind) {
    case "malformed":
      return `malformed ${jsonPlace(issue.at)}: ${issue.reason}`;
    case "stale":
      return `stale: the plan is for tip ${short(issue.planTip)} but the session tip is ${short(issue.sessionTip)}`;
    case "empty-message":
      return `${commitName(issue.commit)}: empty message`;
    case "empty-commit":
      return `${commitName(issue.commit)}: no units`;
    case "unknown-unit":
      return `${commitName(issue.commit)}: unknown unit ${issue.ref}`;
    case "bad-selection":
      return `${commitName(issue.commit)}: ${issue.unit}: ${issue.reason}`;
    case "duplicate": {
      const [a, b] = issue.commits;
      const what = issue.changes.length > 0 ? lines(issue.unit, issue.changes) : issue.unit;
      return `${what} is claimed by commits ${a + 1} and ${b + 1}`;
    }
    case "unassigned": {
      const what = issue.changes.length > 0 ? lines(issue.unit, issue.changes) : issue.unit;
      return `${what} (${asText(issue.path)}) is in no commit`;
    }
    case "path-conflict":
      return `${commitName(issue.commit)}: ${asText(issue.file)} is a file while ${asText(issue.under)} exists`;
    case "unknown-response":
      return `response to unknown comment ${issue.comment}`;
    case "bad-answer":
      return `response to ${issue.comment}: ${issue.reason}`;
    case "section-order":
      return `${commitName(issue.commit)}: section ${issue.section} comes after ${commitName(issue.before)} in ${issue.beforeSection}; sections read story, steps, details, wiring, so move ${commitName(issue.commit)} before ${commitName(issue.before)}, or change its section`;
    case "bad-concern":
      return `${commitName(issue.commit)}: concern: ${issue.reason}`;
    case "too-many-concerns":
      return `${commitName(issue.commit)}: ${issue.unit} has ${issue.count} concerns; a unit takes one per commit (each slice of a split hunk may carry its own), so keep the one that matters`;
    case "bad-offer":
      return `${commitName(issue.commit)}: offer: ${issue.reason}`;
    case "too-many-offers":
      return issue.commit === null
        ? `the plan has ${issue.count} offers; at most ${OFFERS_PER_PLAN}: draw the ones you are sure of as a diagram`
        : `${commitName(issue.commit)} has ${issue.count} offers; at most ${OFFERS_PER_COMMIT} per commit`;
    case "final-mismatch": {
      const tip = issue.expected ? `${issue.expected.mode} ${issue.expected.blob}` : "absent";
      return `${asText(issue.path)}: the last commit has ${issue.got}, the tip has ${tip}`;
    }
    default: {
      const exhaustive: never = issue;
      return exhaustive;
    }
  }
}

function formatWarning(w: PlanWarning): string {
  if (w.kind === "lost-trailer") {
    const from = w.from.map((c) => `${short(c.commit)} ${quoted(c.title, 60)}`);
    const more = w.count - from.length;
    const rest = more === 0 ? "" : ` and ${more} more`;
    return `warning: no new message has ${quoted(w.trailer)}, from ${from.join(", ")}${rest}`;
  }
  if (w.kind === "shared-change-id") {
    const commits = w.commits.map((c) => c + 1);
    const named = commits.length > 10 ? [...commits.slice(0, 10), "…"] : commits;
    return `warning: commits ${named.join(", ")} share ${quoted(w.trailer)}; Gerrit reads that as one change, so keep it on one`;
  }
  if (w.kind === "doubled-change-id") {
    return `warning: ${commitName(w.commit)}: more than one Change-Id; Gerrit takes one a commit`;
  }
  if (w.kind === "long-title") {
    return `warning: ${commitName(w.commit)}: title is ${w.length} characters; keep it to 50`;
  }
  if (w.kind === "question-addressed") {
    return `warning: question ${w.comment} is marked addressed; explain it with "answered" and "at" unless answering it changed the plan`;
  }
  return `warning: comment ${w.comment} from review v${w.review} has no response`;
}

/** How many warnings about trailers are printed; a branch can carry any number of them. */
const MOST_CARRYING = 20;

/** A walk of another's branch writes no split, so what its messages carry is no matter. */
function sayWarnings(warnings: readonly PlanWarning[], mode: ReviewMode): void {
  let carrying = 0;
  for (const w of warnings) {
    const kinds = ["lost-trailer", "shared-change-id", "doubled-change-id"];
    if (!kinds.includes(w.kind)) say(formatWarning(w));
    else if (mode === "split" && ++carrying <= MOST_CARRYING) say(formatWarning(w));
  }
  const unsaid = carrying - MOST_CARRYING;
  if (unsaid > 0) say(`warning: and ${unsaid} more about trailers, ${carrying} in all`);
}

function concernTally(commits: readonly { readonly concerns?: readonly { severity: string }[] }[]) {
  const all = commits.flatMap((c) => c.concerns ?? []);
  const parts = ["blocker", "major", "minor"].flatMap((severity) => {
    const n = all.filter((c) => c.severity === severity).length;
    return n === 0 ? [] : [`${n} ${severity}`];
  });
  return parts.length === 0 ? null : `concerns: ${parts.join(", ")}`;
}

function readPlanArg(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new UsageError(`cannot read ${path}: ${error instanceof Error ? error.message : error}`);
  }
}

/** " --branch x" when the user named a branch, so printed commands reach the same session. */
function branchFlag(args: Args): string {
  const branch = args.values.get("branch");
  return branch === undefined ? "" : ` --branch ${branch}`;
}

function portOf(args: Args): number | undefined {
  const raw = args.values.get("port");
  if (raw === undefined) return undefined;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new UsageError(`--port ${raw} is not a port number`);
  }
  return port === 0 ? undefined : port;
}

function modeOf(args: Args): ReviewMode {
  return args.flags.has("walk") ? "walk" : "split";
}

function sessionOpts(args: Args): { branch?: string; base?: string } {
  const branch = args.values.get("branch");
  const base = args.values.get("base");
  return { ...(branch === undefined ? {} : { branch }), ...(base === undefined ? {} : { base }) };
}

function validate(session: Session, draft: unknown) {
  const verdict = validatePlan(session.diff, draft, { lastReview: session.lastReview() });
  if (!verdict.ok) for (const issue of verdict.issues) say(formatIssue(issue));
  return verdict;
}

async function check(cwd: string, args: Args): Promise<number> {
  const session = await openSession(cwd, sessionOpts(args));
  const path = args.positionals[0];
  const verdict = validate(session, path === undefined ? session.readDraft() : readPlanArg(path));
  if (!verdict.ok) {
    const fix = path ?? relative(cwd, session.draftPath);
    next(
      `fix ${fix}, then follow-me check${path === undefined ? "" : ` ${path}`}${branchFlag(args)}`,
    );
    return 1;
  }
  listPlan(verdict.plan);
  sayWarnings(verdict.warnings, "split");
  const syntax = await checkSyntax(verdict.plan, syntaxOverride(args));
  for (const line of formatSyntax(syntax)) say(line);
  if (syntax.issues.length > 0) {
    next(`fix the commits above so every file parses, then follow-me check${branchFlag(args)}`);
    return 1;
  }
  next("follow-me apply");
  return 0;
}

function syntaxOverride(args: Args): { override?: string } {
  const override = args.values.get("syntax");
  if (override === undefined) return {};
  if (!override.includes("{file}")) throw new UsageError("--syntax needs {file} in the command");
  return { override };
}

function formatSyntax(report: SyntaxReport, mark = ""): string[] {
  const out = report.issues.map(
    (i) => `${mark}${commitName(i.commit)}: ${asText(i.path)}: ${i.message}`,
  );
  for (const i of report.tip) {
    out.push(
      `${mark}${asText(i.path)}: ${i.message} (the tip itself does not parse here, so earlier commits are not checked for it)`,
    );
  }
  const reasons = [...new Set(report.skipped.map((s) => s.reason))];
  const skipped =
    reasons.length === 0
      ? ""
      : `, ${plural(report.skipped.length, "file")} skipped (${reasons.join(", ")})`;
  out.push(`syntax: ${plural(report.checked, "write")} checked${skipped}`);
  return out;
}

function listPlan(plan: ValidPlan): void {
  say(`ok: ${plural(plan.commits.length, "commit")}, plan ${short(plan.hash)}`);
  for (const c of plan.commits) {
    const subject = c.message.split("\n")[0] ?? "";
    say(
      `  ${c.index + 1}  ${subject}  (${plural(c.refs.length, "unit")}, ${plural(c.changes.length, "file")})`,
    );
  }
  const tally = concernTally(plan.commits);
  if (tally !== null) say(tally);
}

/** Runs one command under the session's lock, so two agents never apply or review it at once. */
async function locked<T>(
  session: Session,
  command: string,
  run: (held: HeldLock) => Promise<T>,
): Promise<T> {
  const held = session.lock(command);
  try {
    return await run(held);
  } finally {
    held.release();
  }
}

function splitBranch(session: Session): string {
  return `${session.anchor.branch}-split`;
}

async function apply(cwd: string, args: Args): Promise<number> {
  const session = await openSession(cwd);
  const open = await openOnServer(session, "split");
  if (open !== null) return applyHosted(session, args, open);
  const code = await locked(session, "apply", () => applyLocked(session, args));
  if (code === 0) next("follow-me review");
  return code;
}

/** Where `apply` and the background checks write the split. */
function splitTarget(session: Session, args: Args): SplitTarget {
  return {
    name: args.values.get("name") ?? splitBranch(session),
    sign: signMode(args),
    force: args.flags.has("force"),
  };
}

/** The draft as apply accepts it: valid, and parsing unless --allow-syntax-errors. */
async function gate(session: Session, args: Args) {
  const verdict = validate(session, session.readDraft());
  if (!verdict.ok) return null;
  const syntax = await checkSyntax(verdict.plan, syntaxOverride(args));
  const allowed = args.flags.has("allow-syntax-errors");
  if (syntax.issues.length > 0) {
    for (const line of formatSyntax(syntax, allowed ? "warning: " : "")) say(line);
    if (!allowed) {
      say("refusing to apply: fix the commits above, or pass --allow-syntax-errors");
      return null;
    }
  }
  return { ...verdict, syntax };
}

/** Tells the open page to read checks/ again, when it has a mark to show or to take away. */
async function tellPage(
  session: Session,
  open: Open,
  version: PlanVersion,
  before: Checks | null,
): Promise<void> {
  if (!marks(before) && !marks(session.checks(version))) return;
  // The record is on disk; a review that ended meanwhile, or an older server, has no page to tell.
  await postChecks(open.port, open.summary).catch(() => {});
}

/**
 * Applies while the review server hosts the session. The server holds the session lock, so the
 * write runs under it. The page swaps to the new plan version first and the split follows.
 */
async function applyHosted(session: Session, args: Args, open: Open): Promise<number> {
  rememberPort(session, open.port);
  const target = splitTarget(session, args);
  const gated = await gate(session, args);
  if (gated === null) return 1;
  const { plan, syntax, warnings } = gated;
  const version = session.freeze(plan);
  const before = session.checks(version);
  markRunning(session, version, plan.hash, "split");
  if (version === open.summary.version) {
    say(`plan v${version} is already open: ${sessionUrl(open.port, open.summary)}`);
  } else {
    const swapped = await swapVersion(open.port, open.summary, version, plan.hash);
    say(`follow-me review: ${sessionUrl(open.port, swapped)}`);
    say(`the page now shows plan v${version}; the comments on v${open.summary.version} are saved`);
  }
  sayWarnings(warnings, "split");
  // The page already shows the plan, so what stops the write has to reach it too.
  let failure: string | null = null;
  try {
    if ((await writeSplit(session, plan, version, target, say)) === "differs") {
      failure = `the tree of ${target.name} differs from ${session.anchor.branch}`;
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    say(`${target.name} not written: ${failure}`);
  }
  markDone(session, version, { issues: syntax.issues, blocked: false, failure });
  await tellPage(session, open, version, before);
  if (failure !== null) return 1;
  next(then(again(session)));
  return 0;
}

function signMode(args: Args): SignMode {
  const on = args.flags.has("sign");
  const off = args.flags.has("no-sign");
  if (on && off) throw new UsageError("--sign and --no-sign cannot be used together");
  return on ? "on" : off ? "off" : "config";
}

async function applyLocked(session: Session, args: Args): Promise<number> {
  const target = splitTarget(session, args);
  const gated = await gate(session, args);
  if (gated === null) return 1;
  const { plan, syntax, warnings } = gated;
  const version = session.freeze(plan);
  sayWarnings(warnings, "split");
  const written = await writeSplit(session, plan, version, target, say);
  markDone(session, version, { issues: syntax.issues, blocked: false, failure: null });
  return written === "differs" ? 1 : 0;
}

function promptInput(
  session: Session,
  mode: ReviewMode,
  args: Args,
  changes?: Changes,
): PromptInput {
  const common = {
    diff: session.diff,
    draftPath: session.draftPath,
    checkCommand: `follow-me check${branchFlag(args)}`,
    ...skillFile(),
    ...(changes === undefined ? {} : { changes }),
  };
  if (mode === "walk") return { ...common, mode };
  const previous = session.plans().at(-1);
  return {
    ...common,
    mode,
    previousPlan: previous?.file ?? null,
    review: session.lastReview(),
    previousCommits: previous === undefined ? [] : projectedCommits(session, previous.version),
  };
}

/** The skill this package ships, which holds the rules prompt.md points at; none if it is missing. */
function skillFile(): { skillPath?: string } {
  try {
    return { skillPath: join(findSkillDir(), "SKILL.md") };
  } catch (error) {
    if (error instanceof InstallError) return {};
    throw error;
  }
}

/** The commits of a frozen plan as projected now, or none when it no longer fits the branch. */
function projectedCommits(session: Session, version: PlanVersion): readonly ProjectedCommit[] {
  return shownPlan(session, version).commits;
}

/** Writes the one-commit-per-file draft with no agent. */
function naive(session: Session, cwd: string, args: Args): number {
  if (args.flags.has("walk")) {
    throw new UsageError("--naive writes no story, so --walk does not apply");
  }
  const draft = naiveDraft(session.diff, asText);
  session.writeDraft(draft);
  const verdict = validate(session, draft);
  if (!verdict.ok) return 1;
  say(
    `wrote ${relative(cwd, session.draftPath)} (${plural(verdict.plan.commits.length, "commit")})`,
  );
  next("follow-me apply");
  return 0;
}

async function plan(cwd: string, args: Args): Promise<number> {
  if (!args.flags.has("naive")) {
    console.error(
      "follow-me plan: there is no built-in model planner; your coding agent writes the draft from `follow-me prompt`, or use --naive for one commit per file",
    );
    return 1;
  }
  return naive(await openSession(cwd, sessionOpts(args)), cwd, args);
}

/** The latest frozen plan, or the draft frozen now when it validates. */
function latestPlan(session: Session): { version: PlanVersion; plan: ValidPlan } | null {
  const stored = session.plans().at(-1);
  if (stored !== undefined) {
    const verdict = validate(session, serializePlanFile(stored.file));
    return verdict.ok ? { version: stored.version, plan: verdict.plan } : null;
  }
  const verdict = validate(session, session.readDraft());
  if (!verdict.ok) return null;
  return { version: session.freeze(verdict.plan), plan: verdict.plan };
}

type Prepared = { readonly version: PlanVersion; readonly plan: ValidPlan };

function announce(url: string, args: Args): void {
  say(`follow-me review: ${url}`);
  if (!args.flags.has("no-open")) openBrowser(url);
}

/** Where a review went: refused before hosting, hosted by another process, or by this one. */
type Hosted =
  | { readonly kind: "refused" }
  | { readonly kind: "elsewhere"; readonly port: number; readonly summary: HostedSummary }
  | { readonly kind: "ended" }
  | { readonly kind: "stopped" };

/** The server that already runs for this user, or one on --port that answers as ours. */
async function runningServer(home: string, port: number | undefined): Promise<number | null> {
  const live = await currentServer(home);
  if (live !== null) return live.port;
  if (port !== undefined && (await probeHealth(port)) !== null) return port;
  return null;
}

/**
 * Hosts the session on the user's one review server. A running server gets the session and the
 * CLI exits; otherwise this process becomes the server, in the foreground or, with --detach, as
 * a background process. The CLI prepares the plan under the session lock and hands the lock to
 * whichever process hosts it. report runs when a foreground review ends.
 */
async function hostReview(
  session: Session,
  mode: ReviewMode,
  args: Args,
  prepare: () => Promise<Prepared | null>,
  report: (review: Review) => void,
): Promise<Hosted> {
  const home = stateDir();
  const open = await openOnServer(session, mode);
  if (open !== null) {
    rememberPort(session, open.port);
    announce(sessionUrl(open.port, open.summary), args);
    return { kind: "elsewhere", ...open };
  }
  return locked(session, "review", async (held) => {
    const prepared = await prepare();
    if (prepared === null) return { kind: "refused" };
    const registration: Registration = {
      dir: session.dir,
      mode,
      version: prepared.version,
      hash: prepared.plan.hash,
      lockToken: held.token,
    };
    const port = portOf(args) ?? rememberedPort(session);
    let started: Started;
    const running = await runningServer(home, port);
    if (running !== null) started = { kind: "attached", port: running };
    else if (args.flags.has("detach")) {
      const server = await spawnDetached(home, port);
      if (port !== undefined && server.port !== port) say(portFallbackMessage(port, server.port));
      started = { kind: "attached", port: server.port };
    } else started = await startOrAttach(home, port, say);

    rememberPort(session, started.kind === "attached" ? started.port : started.host.port);
    if (started.kind === "attached") {
      const summary = await registerWith(started.port, registration);
      announce(sessionUrl(started.port, summary), args);
      return { kind: "elsewhere", port: started.port, summary };
    }
    const { host } = started;
    const { summary, done } = await host.register(registration);
    announce(sessionUrl(host.port, summary), args);
    const review = await done;
    if (review === null) return { kind: "stopped" };
    report(review);
    const others = host.sessions().length;
    say(
      others > 0
        ? `still serving ${plural(others, "other session")} at ${host.url}; this process exits after they end`
        : `the server exits in ${Math.ceil(idleMs() / 1000)}s unless another review starts; ctrl-c stops it now`,
    );
    await host.closed;
    return { kind: "ended" };
  });
}

function exitCode(hosted: Hosted): number {
  if (hosted.kind === "stopped") {
    console.error("follow-me: the server stopped before the review ended; its comments are kept");
  }
  return hosted.kind === "refused" || hosted.kind === "stopped" ? 1 : 0;
}

function alreadyReviewed(session: Session, version: PlanVersion, args: Args): boolean {
  if (!reviewsOf(session).some((r) => r.version === version)) return false;
  console.error(
    `follow-me: plan v${version} already has a review; read it with \`follow-me report${branchFlag(args)}\``,
  );
  return true;
}

/** This session's review, of this mode or any, on the user's server when that holds its lock. */
async function openOnServer(session: Session, mode: ReviewMode | null): Promise<Open | null> {
  const live = await currentServer(stateDir());
  if (live === null) return null;
  const id = sessionIdOf(session.dir);
  // A server still restoring answers this once it has, and only then holds the lock.
  const summary = (await listSessions(live.port)).find(
    (s) => s.id === id && (mode === null || s.mode === mode),
  );
  const lock = session.lockState();
  if (summary === undefined || lock.kind !== "held" || lock.pid !== live.pid) return null;
  rememberPort(session, live.port);
  return { port: live.port, summary };
}

/**
 * The session's review after its server died: the lock still names the dead server. A fresh
 * server takes the port the old one had, so the open page's origin stays valid and it reconnects;
 * the session registers again from disk, where the page autosaved everything. Null when the
 * session was not hosted by a dead server or its review already ended.
 */
async function revive(session: Session): Promise<Open | null> {
  const home = stateDir();
  const record = readServerRecord(home);
  const lock = session.lockState();
  if (record === null || lock.kind !== "stale" || lock.pid !== record.pid) return null;
  const latest = session.plans().at(-1);
  if (latest === undefined || reviewsOf(session).some((r) => r.version === latest.version)) {
    return null;
  }
  const server = (await currentServer(home)) ?? (await spawnDetached(home, record.port));
  const registration: Registration = {
    dir: session.dir,
    mode: reviewMode(session),
    version: latest.version,
    hash: latest.hash,
    lockToken: null,
  };
  let summary: HostedSummary;
  try {
    summary = await registerWith(server.port, registration);
  } catch (error) {
    if (error instanceof RegistrationError) return null;
    throw error;
  }
  rememberPort(session, server.port);
  say(
    "review server restarted; comments and replies are kept, but a Submit, resolve or edit you had not read is not announced again",
  );
  if (server.port !== record.port) {
    say(portFallbackMessage(record.port, server.port));
    say(`follow-me review: ${sessionUrl(server.port, summary)}`);
    say("the open page cannot follow it to the new port; reopen it at that URL");
  }
  return { port: server.port, summary };
}

function timeoutOf(args: Args): number | undefined {
  const raw = args.values.get("timeout");
  if (raw === undefined) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new UsageError(`--timeout ${raw} is not a number of seconds`);
  }
  return seconds;
}

/** Every finished review, oldest first, including reviewer reviews older builds stored apart. */
function reviewsOf(session: Session): StoredReview[] {
  const seen = new Set<PlanVersion>();
  return [...session.reviews(), ...session.walkReviews()]
    .filter((r) => !seen.has(r.version) && seen.add(r.version))
    .sort((a, b) => a.version - b.version);
}

function savedReview(session: Session, version: PlanVersion): Review | null {
  return reviewsOf(session).find((r) => r.version === version)?.review ?? null;
}

/**
 * Polls the server until it no longer hosts the session, then reads the review it saved. Null
 * when the server stopped without one; "timeout" when the review is still open at the deadline.
 */
async function waitForEnd(
  session: Session,
  hosted: { readonly port: number; readonly summary: HostedSummary },
  timeout: number | undefined,
): Promise<Review | null | "timeout"> {
  const deadline = timeout === undefined ? Number.POSITIVE_INFINITY : Date.now() + timeout * 1000;
  while (await stillHosted(hosted.port, hosted.summary)) {
    if (Date.now() >= deadline) return "timeout";
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return savedReview(session, hosted.summary.version);
}

function reportSaved(review: Review): void {
  say(`review v${review.planVersion} saved with ${plural(review.comments.length, "comment")}`);
  next("follow-me report");
}

function prepareSplit(session: Session, args: Args): () => Promise<Prepared | null> {
  return async () => {
    const latest = latestPlan(session);
    if (latest === null || alreadyReviewed(session, latest.version, args)) return null;
    return latest;
  };
}

/**
 * Author mode when a split branch was applied for the latest plan: the plan is the author's own
 * and the review is of it. Otherwise the reader is a reviewer meeting the branch, so the plan only
 * orders the reading and nothing is applied. The wire keeps calling that mode "walk".
 */
function reviewMode(session: Session): ReviewMode {
  const latest = session.plans().at(-1);
  if (latest === undefined) return "walk";
  if (session.applied()?.version === latest.version) return "split";
  // The page opens before the split is written; its checks record says what it was opened as.
  return session.checks(latest.version)?.mode ?? "walk";
}

/** Hosts the review of the session: the plan for its author, or the code for a reviewer. */
async function review(cwd: string, args: Args): Promise<number> {
  const session = await openFresh(cwd, args);
  const timeout = timeoutOf(args);
  if (timeout !== undefined && !args.flags.has("wait")) {
    throw new UsageError("--timeout only applies with --wait");
  }
  const open = await openOnServer(session, null);
  const mode = open?.summary.mode ?? reviewMode(session);
  const prepare = mode === "split" ? prepareSplit(session, args) : () => walkPlan(session, args);
  const hosted = await hostReview(session, mode, args, prepare, reportSaved);
  if (hosted.kind !== "elsewhere") return exitCode(hosted);
  if (!args.flags.has("wait")) {
    next("end the review on the page, then follow-me report");
    return 0;
  }
  const ended = await waitForEnd(session, hosted, timeout);
  if (ended === "timeout") {
    console.error(
      `follow-me: the review is still open after ${timeout}s; run \`follow-me review --wait\` again to keep waiting`,
    );
    return 1;
  }
  if (ended === null) return exitCode({ kind: "stopped" });
  reportSaved(ended);
  return 0;
}

/** Why split needs a new draft before it can go on, or null when draft.json is ready. */
function draftNeed(session: Session, cwd: string, args: Args): string | null | "invalid" {
  let draft: unknown;
  try {
    draft = session.readDraft();
  } catch (error) {
    if (error instanceof MissingDraftError) return `no draft for ${session.anchor.branch} yet`;
    throw error;
  }
  const verdict = validatePlan(session.diff, draft, { lastReview: session.lastReview() });
  if (!verdict.ok) {
    if (verdict.issues.some((issue) => issue.kind === "stale")) {
      return `the draft for ${session.anchor.branch} was written for an older tip`;
    }
    for (const issue of verdict.issues) say(formatIssue(issue));
    next(`fix ${relative(cwd, session.draftPath)}, then follow-me split${branchFlag(args)}`);
    return "invalid";
  }
  const { hash } = verdict.plan;
  const reviewed = session
    .plans()
    .find((p) => p.hash === hash && session.reviews().some((r) => r.version === p.version));
  if (reviewed !== undefined) {
    return `plan v${reviewed.version} of ${session.anchor.branch} already has a review and needs a new draft that answers it`;
  }
  listPlan(verdict.plan);
  return null;
}

/** Writes the prompt for an agent and prints what to tell it and what to run after. */
function handOff(session: Session, cwd: string, args: Args, why: string): void {
  session.writePrompt(renderPrompt(promptInput(session, "split", args)));
  const prompt = relative(cwd, session.promptPath);
  say(`${why}.`);
  say(
    `Have your coding agent follow ${prompt} and write ${relative(cwd, session.draftPath)}, then run:`,
  );
  say(`  follow-me check${branchFlag(args)}`);
  say(`  follow-me split${branchFlag(args)}`);
  next(`hand ${prompt} to your agent`);
}

/**
 * The author's one command: extract, apply the agent's draft, and open the review on the user's
 * server. It stops with a handoff whenever there is no valid draft.
 */
async function split(cwd: string, args: Args): Promise<number> {
  const session = await openFresh(cwd, args);
  say(headline(session));
  const open = await openOnServer(session, "split");
  if (open !== null) {
    rememberPort(session, open.port);
    announce(sessionUrl(open.port, open.summary), args);
    const fixed = await takeFix(session, open, args, cwd);
    if (fixed !== null) return fixed;
    next("end the review on the page, then follow-me report");
    return 0;
  }
  const need = draftNeed(session, cwd, args);
  if (need === "invalid") return 1;
  if (need !== null) {
    handOff(session, cwd, args, need);
    return 1;
  }
  const draft = draftState(session);
  if (draft.kind !== "valid") return 1;
  const detached = { ...args, flags: new Set([...args.flags, "detach"]) };
  const { hosted, outcome } = await openThenCheck(session, "split", detached, draft);
  if (hosted.kind !== "elsewhere") return exitCode(hosted);
  if (outcome === "fix") {
    next(fixStep(session, cwd));
    return 1;
  }
  next("end the review on the page, then follow-me report");
  return 0;
}

/** The mode a bare `follow-me` works in: a split already applied, else whoever wrote the branch. */
async function entryMode(session: Session, args: Args): Promise<ReviewMode> {
  if (args.flags.has("author") && args.flags.has("reviewer")) {
    throw new UsageError("--author and --reviewer cannot be used together");
  }
  if (args.flags.has("reviewer")) return "walk";
  if (args.flags.has("author")) return "split";
  if (reviewMode(session) === "split") return "split";
  return (await isOwnWork(session.root, session.anchor.base, session.anchor.tip))
    ? "split"
    : "walk";
}

type ValidDraft = {
  readonly kind: "valid";
  readonly prepared: ValidPlan;
  readonly warnings: readonly PlanWarning[];
};

/** What the draft on disk amounts to for the branch as it is now. */
type DraftState =
  | { readonly kind: "missing" }
  | { readonly kind: "stale" }
  | { readonly kind: "invalid" }
  | ValidDraft;

function draftState(session: Session): DraftState {
  let draft: unknown;
  try {
    draft = session.readDraft();
  } catch (error) {
    if (error instanceof MissingDraftError) return { kind: "missing" };
    throw error;
  }
  const verdict = validatePlan(session.diff, draft, { lastReview: session.lastReview() });
  if (verdict.ok) return { kind: "valid", prepared: verdict.plan, warnings: verdict.warnings };
  if (verdict.issues.some((issue) => issue.kind === "stale")) return { kind: "stale" };
  for (const issue of verdict.issues) say(formatIssue(issue));
  return { kind: "invalid" };
}

/** The newest review of a plan that still fits the branch, or null. */
function reviewedPlan(session: Session): StoredReview | null {
  const reviews = reviewsOf(session);
  for (const stored of reviews.toReversed()) {
    const plan = session.plans().find((p) => p.version === stored.version);
    if (
      plan !== undefined &&
      validatePlan(session.diff, serializePlanFile(plan.file), { frozen: true }).ok
    ) {
      return stored;
    }
  }
  return null;
}

/** Prints the finished review's report, which is what the agent works from from here on. */
async function finished(session: Session, stored: StoredReview): Promise<number> {
  const text = await renderStored(session, stored);
  if (text === null) return 1;
  // A review that swapped versions holds what its earlier versions said too.
  const said = stored.review.comments.length + (stored.review.carried?.length ?? 0);
  say(`review v${stored.version} ended with ${plural(said, "comment")}`);
  process.stdout.write(text);
  say();
  await sayUnwritten(session, stored.version);
  next(`done; the user can port it with ${command(session, "report --json")}`);
  return 0;
}

type Moved = NonNullable<Awaited<ReturnType<typeof sinceLastPlan>>>;

/** Whether draft.json was written for the branch's current tip; a missing draft was not. */
function draftForTip(session: Session): boolean {
  try {
    const raw = session.readDraft();
    return (
      typeof raw === "object" && raw !== null && "tip" in raw && raw.tip === session.anchor.tip
    );
  } catch (error) {
    if (error instanceof MissingDraftError) return false;
    throw error;
  }
}

/**
 * The branch moved after the latest plan. The first call writes that plan carried over to the new
 * tip as draft.json; while the draft does not validate, each call writes the prompt with what
 * changed and hands off. Null when the draft is ready, so the entry applies it as usual.
 */
function evolveHandoff(
  session: Session,
  cwd: string,
  mode: ReviewMode,
  args: Args,
  moved: Moved,
  hosted: boolean,
  submitted: boolean,
): number | null {
  if (!draftForTip(session)) session.writeDraft(serializePlanFile(moved.draft));
  if (draftState(session).kind === "valid") return null;
  session.writePrompt(renderPrompt(promptInput(session, mode, args, moved)));
  say(`wrote ${relative(cwd, session.promptPath)}`);
  const step = `assign the new units in ${relative(cwd, session.draftPath)}, then ${runAgain(session)}`;
  if (!hosted) next(step);
  else if (wakingAgent() !== null) next(`${step}; ${again(session)}`);
  else next(submitted ? step : `${step}; ${STILL_WORKING}`);
  return 0;
}

const STILL_WORKING = "the reviewer is still working";
const UNCOMMITTED = "leave fixes uncommitted, for the user to commit from the page";
const UNCOMMITTED_RULE =
  "fixes show on the page as you save them: do not commit, and git add any new file";

/**
 * The work left once the page of a frozen plan is up: parse its files, then write the split.
 * "fix" when files do not parse, so the plan has to change; the page marks them.
 */
async function finish(
  session: Session,
  open: Open | null,
  version: PlanVersion,
  plan: ValidPlan,
  mode: ReviewMode,
  args: Args,
): Promise<"ok" | "fix"> {
  const allowed = args.flags.has("allow-syntax-errors");
  const before = session.checks(version);
  const job = {
    version,
    plan,
    mode,
    syntax: syntaxOverride(args),
    allowSyntaxErrors: allowed,
    split: splitTarget(session, args),
    report: (syntax: SyntaxReport) => formatSyntax(syntax, allowed ? "warning: " : ""),
  };
  const result = await finishPlan(session, job, say);
  if (open !== null) await tellPage(session, open, version, before);
  return result.blocked && session.plans().at(-1)?.version === version ? "fix" : "ok";
}

/** How long a launch waits for its checks before it lets the agent get back to listening. */
const CHECKS_GRACE_MS = 3_000;
/** How long the process that runs them has to take them over. */
const CHECKS_START_MS = 30_000;

function checksGraceMs(): number {
  const raw = process.env["FOLLOW_ME_CHECKS_GRACE_MS"];
  const ms = Number(raw);
  return raw !== undefined && Number.isInteger(ms) && ms >= 0 ? ms : CHECKS_GRACE_MS;
}

/** The flags of this call that change what the checks do. */
function checkFlags(args: Args): string[] {
  const values = ["syntax", "name"].flatMap((name) => {
    const value = args.values.get(name);
    return value === undefined ? [] : [`--${name}`, value];
  });
  const flags = ["allow-syntax-errors", "force", "sign", "no-sign"]
    .filter((flag) => args.flags.has(flag))
    .map((flag) => `--${flag}`);
  return [...values, ...flags];
}

type Outcome = "ok" | "fix" | "running";

/**
 * Checks a plan that is already shown and writes its split. Where a background command wakes the
 * agent, this runs in a process of its own, so the agent is free to listen meanwhile: "running"
 * when it outlasts the grace.
 */
async function runChecks(
  session: Session,
  open: Open | null,
  version: PlanVersion,
  plan: ValidPlan,
  mode: ReviewMode,
  args: Args,
): Promise<Outcome> {
  const script = process.argv[1];
  if (wakingAgent() === null || script === undefined) {
    return finish(session, open, version, plan, mode, args);
  }
  markRunning(session, version, plan.hash, mode);
  const log = join(session.dir, "checks", `v${version}.log`);
  refuseStateLinks(log);
  mkdirSync(dirname(log), { recursive: true });
  // One descriptor from opening to reading, so what is read is the file the child wrote.
  const out = openSync(log, "w+");
  try {
    const what = [
      "checks",
      "--dir",
      session.dir,
      "--version",
      String(version),
      ...checkFlags(args),
    ];
    const child = spawn(process.execPath, [...process.execArgv, script, ...what], {
      detached: true,
      stdio: ["ignore", out, out],
    });
    child.unref();
    const began = Date.now();
    let ended = false;
    for (;;) {
      const record = session.checks(version);
      ended = child.exitCode !== null || child.signalCode !== null;
      // Until it has taken the record over, a later call would take it for a stopped run.
      const busy = record?.state === "running" && record.pid === child.pid;
      const waited = Date.now() - began;
      if (ended || (busy && waited >= checksGraceMs()) || waited >= CHECKS_START_MS) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!ended) {
      say(`the checks of plan v${version} are still running; the listener wakes you if they fail`);
      return "running";
    }
    process.stdout.write(readFrom(out));
    const record = session.checks(version);
    const blocked = record?.state === "done" && record.blocked;
    return blocked && session.plans().at(-1)?.version === version ? "fix" : "ok";
  } finally {
    closeSync(out);
  }
}

/**
 * Everything in an open file, read by position: a child that wrote to the same descriptor has
 * moved its offset to the end.
 */
function readFrom(fd: number): Buffer {
  const all = Buffer.alloc(fstatSync(fd).size);
  let at = 0;
  while (at < all.length) {
    const read = readSync(fd, all, at, all.length - at, at);
    if (read === 0) break;
    at += read;
  }
  return all.subarray(0, at);
}

/** What a launch leaves running: the checks and the split of a plan the page already shows. */
async function checks(args: Args): Promise<number> {
  const dir = args.values.get("dir");
  const version = Number(args.values.get("version"));
  if (dir === undefined) throw new UsageError("checks needs --dir and --version");
  const session = await openSessionAt(dir);
  const stored = session.plans().find((p) => p.version === version);
  if (stored === undefined) return 1;
  const verdict = validatePlan(session.diff, serializePlanFile(stored.file), { frozen: true });
  if (!verdict.ok) return 1;
  const mode = session.checks(stored.version)?.mode ?? "walk";
  const open = await openOnServer(session, null);
  await finish(session, open, stored.version, verdict.plan, mode, args);
  return 0;
}

/**
 * Shows the reviewer a valid draft's plan first; the syntax checks and the split follow. The
 * validator has already passed it, so a plan it rejects never gets this far.
 */
async function openThenCheck(
  session: Session,
  mode: ReviewMode,
  args: Args,
  draft: ValidDraft,
): Promise<{ readonly hosted: Hosted; readonly outcome: Outcome }> {
  // Bad --syntax or --sign flags stop here, before a page opens.
  syntaxOverride(args);
  signMode(args);
  const frozen: { version: PlanVersion | null } = { version: null };
  const prepare = async (): Promise<Prepared | null> => {
    const version = session.freeze(draft.prepared);
    if (alreadyReviewed(session, version, args)) return null;
    markRunning(session, version, draft.prepared.hash, mode);
    frozen.version = version;
    return { version, plan: draft.prepared };
  };
  const hosted = await hostReview(session, mode, args, prepare, reportSaved);
  if (hosted.kind !== "elsewhere" || frozen.version === null) return { hosted, outcome: "ok" };
  sayWarnings(draft.warnings, mode);
  const outcome = await runChecks(session, hosted, frozen.version, draft.prepared, mode, args);
  return { hosted, outcome };
}

/** Finishes the checks a follow-me that was stopped in the middle left behind. */
async function resume(session: Session, open: Open | null, args: Args): Promise<Outcome> {
  const latest = session.plans().at(-1);
  if (latest === undefined) return "ok";
  const record = session.checks(latest.version);
  if (record === null || record.hash !== latest.hash || !interrupted(record)) return "ok";
  const verdict = validatePlan(session.diff, serializePlanFile(latest.file), { frozen: true });
  if (!verdict.ok) return "ok";
  say(`finishing the checks of plan v${latest.version}, which a stopped follow-me left`);
  return runChecks(session, open, latest.version, verdict.plan, record.mode, args);
}

/** The record of a version whose files did not parse, or whose split could not be written. */
function unfinished(session: Session, version: PlanVersion) {
  const record = session.checks(version);
  return record?.state === "done" && (record.blocked || record.failure !== null) ? record : null;
}

/** The `next:` step while the open plan has files that do not parse. */
function fixStep(session: Session, cwd: string, submitted = false): string {
  const draft = relative(cwd, session.draftPath);
  const step = `fix ${draft} so every file parses, then ${runAgain(session)}; the page takes it as a new plan version and keeps the comments`;
  if (wakingAgent() !== null) return `${step}; ${again(session)}`;
  return submitted ? step : `${STILL_WORKING}; ${step}`;
}

/** The split that could not be written, and what writes it. */
function notWritten(session: Session, why: string): string {
  return `${splitBranch(session)} was not written: ${why}; fix it, then run ${command(session, "apply")}`;
}

/** Where the checks of the plan on the page stand, when there is something to say. */
function sayChecks(session: Session, version: PlanVersion): void {
  if (underway(session.checks(version))) {
    say(`the checks of plan v${version} are still running`);
    return;
  }
  const record = unfinished(session, version);
  if (record === null || record.blocked || record.failure === null) return;
  say(
    record.mode === "split"
      ? notWritten(session, record.failure)
      : `checks failed: ${record.failure}`,
  );
}

/** How long a report waits for another follow-me that is still writing the split. */
const SPLIT_REPORT_WAIT_MS = 60_000;

/**
 * Ends a review's account of its split: waits for a follow-me that is still writing it, so the
 * report does not come back first, and says what it is missing, if anything.
 */
async function sayUnwritten(session: Session, version: PlanVersion): Promise<void> {
  const deadline = Date.now() + SPLIT_REPORT_WAIT_MS;
  for (;;) {
    const at = session.checks(version);
    if (at?.mode !== "split" || !underway(at)) break;
    if (Date.now() > deadline) {
      say(`${splitBranch(session)} is still being written; check it is there before using it`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const record = unfinished(session, version);
  if (record === null || record.mode !== "split") return;
  say(notWritten(session, record.failure ?? "some files do not parse"));
}

/**
 * While the open plan has files that do not parse, a rewritten draft is the fix: it swaps in as a
 * new version. --allow-syntax-errors instead writes the split of the plan on the page. Null when
 * there is nothing more to do, so the caller goes on.
 */
async function takeFix(
  session: Session,
  open: Open,
  args: Args,
  cwd: string,
): Promise<number | null> {
  const { version } = open.summary;
  if (unfinished(session, version)?.blocked !== true) return null;
  const draft = draftState(session);
  const shown = session.plans().find((p) => p.version === version);
  if (draft.kind === "valid" && draft.prepared.hash !== shown?.hash) {
    return swapOpenPage(session, open, args, cwd, false);
  }
  if (args.flags.has("allow-syntax-errors") && shown !== undefined) {
    const verdict = validatePlan(session.diff, serializePlanFile(shown.file), { frozen: true });
    if (verdict.ok) await finish(session, open, version, verdict.plan, open.summary.mode, args);
    return null;
  }
  if (draft.kind !== "invalid") return null;
  next(then(`fix the draft, then ${runAgain(session)}`));
  return 1;
}

/**
 * Moves the open page onto the draft, threads and all, then checks it and writes its split (only a
 * split has one; a reviewer's walk is just frozen).
 */
async function swapOpenPage(
  session: Session,
  open: Open,
  args: Args,
  cwd: string,
  submitted: boolean,
): Promise<number> {
  const draft = draftState(session);
  if (draft.kind !== "valid") return 1;
  syntaxOverride(args);
  signMode(args);
  const { mode } = open.summary;
  const version = session.freeze(draft.prepared);
  markRunning(session, version, draft.prepared.hash, mode);
  const swapped =
    version === open.summary.version
      ? open.summary
      : await swapVersion(open.port, open.summary, version, draft.prepared.hash);
  const carried = await fetchCarried(open.port, swapped);
  const changed = carried.filter((c) => c.changed);
  say(
    `swapped the open page to plan v${version}; carried ${plural(carried.length, "comment")}, ${changed.length} changed`,
  );
  for (const { comment, path, newLine } of changed) {
    const where = path === null ? "no file" : newLine === null ? path : `${path}:${newLine}`;
    say(`  ${comment.id} now on ${where}`);
  }
  sayWarnings(draft.warnings, mode);
  const page = { port: open.port, summary: swapped };
  if ((await runChecks(session, page, version, draft.prepared, mode, args)) === "fix") {
    next(fixStep(session, cwd, submitted));
    return 1;
  }
  const reply = command(session, 'reply <id> --body "<what changed and where>"');
  const step = `reply on each changed thread with ${reply}, then ${again(session)}`;
  next(submitted ? step : during(step));
  return 0;
}

/** Writes the prompt for the agent and says where; used whenever there is no plan to review. */
function promptHandoff(session: Session, cwd: string, mode: ReviewMode, args: Args): number {
  session.writePrompt(renderPrompt(promptInput(session, mode, args)));
  const prompt = relative(cwd, session.promptPath);
  const draft = relative(cwd, session.draftPath);
  say(`wrote ${prompt}`);
  next(`write ${draft} from ${prompt}, then ${runAgain(session)}`);
  return 0;
}

/**
 * --wait, else how long one call listens. A Claude Code session is woken by `follow-me wait`, so
 * its calls return at once.
 */
function waitOf(args: Args, agent: string | null): number {
  const raw = args.values.get("wait");
  if (raw === undefined) return agent === null ? ENTRY_WAIT_SECONDS : 0;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new UsageError(`--wait ${raw} is not a number of seconds`);
  }
  return Math.min(seconds, MAX_ENTRY_WAIT_SECONDS);
}

/** One call fits inside a harness's tool timeout, so the agent's loop is one command per turn. */
const ENTRY_WAIT_SECONDS = 90;
const MAX_ENTRY_WAIT_SECONDS = 300;

function placeOf(session: Session): Place {
  return { root: session.root, branch: session.anchor.branch };
}

/** A command for this review that works from anywhere: it names the repository and the branch. */
function command(session: Session, args = ""): string {
  return `\`${commandFor(placeOf(session), args)}\``;
}

/** A second command of the same line, which the first one's `cd` already placed. */
function alsoRun(session: Session, args: string): string {
  return `\`${commandOn(placeOf(session), args)}\``;
}

/** The entry again, to act on what the agent just did rather than to listen. */
function runAgain(session: Session): string {
  return `run ${command(session)} again`;
}

/** How the agent goes on hearing the reviewer: its background listener, or another call. */
function again(session: Session): string {
  const agent = wakingAgent();
  if (agent === null) return runAgain(session);
  return isListening(agent, session.dir)
    ? "the listener wakes you when the reviewer posts"
    : startListener(placeOf(session));
}

/** How an agent that is woken answers: it starts its listener first, unless one is running. */
function answering(session: Session, reply: string): string {
  const agent = wakingAgent();
  if (agent !== null && isListening(agent, session.dir)) {
    return `answer with ${command(session, reply)}; ${again(session)}`;
  }
  return `first ${again(session)}, then answer with ${alsoRun(session, reply)}`;
}

/** A step said during a review: where nothing wakes the agent, it is told the reviewer is there. */
function during(step: string): string {
  return wakingAgent() === null ? `${STILL_WORKING}; ${step}` : step;
}

/** The same, said after the step. */
function then(step: string): string {
  return wakingAgent() === null ? `${step}; ${STILL_WORKING}` : step;
}

/** The step that names the oldest rewrite still waiting for a version, or null. */
async function rewriteStep(session: Session, open: Open): Promise<string | null> {
  for (const request of await fetchRequests(open.port, open.summary)) {
    const missing = SUGGESTION_KEYS.filter((key) => request.options[key] === undefined);
    if (missing.length === 0) continue;
    const send = command(session, `suggest ${request.id}`);
    return during(`${request.id} waits for ${missing.join(", ")}: ${send}, then ${again(session)}`);
  }
  return null;
}

/** The step that names the oldest drawing request the agent has not answered, or null. */
async function drawingStep(session: Session, open: Open): Promise<string | null> {
  const [first] = await fetchWaitingDrawings(open.port, open.summary);
  if (first === undefined) return null;
  const reply = command(session, `reply ${first} --diagram <file>`);
  return during(`${first} waits for your diagram: ${reply}, then ${again(session)}`);
}

/** The per-test step while a state map waits for it, said as a `next:` of the listening loop. */
async function testsStep(session: Session, open: Open): Promise<string | null> {
  if (!(await mapWantsTests(session, open))) return null;
  return during(`${perTestStep(session)}; then ${again(session)}`);
}

/**
 * Where the agent writes lcov files, relative to the repository: inside the session, which
 * `.follow-me/`'s own .gitignore hides and which goes when the session goes, so no run leaves a
 * file in the repo.
 */
function lcovDir(session: Session): string {
  const dir = join(session.dir, "lcov");
  refuseStateLinks(dir);
  mkdirSync(dir, { recursive: true });
  return relative(session.root, dir);
}

/** The aggregate run to take when a review opens. */
function coverageStep(session: Session): string {
  const lcov = `${lcovDir(session)}/all.info`;
  return `if the project has tests, run them with coverage at the tip, lcov to ${lcov}, and pass it to ${command(session, `coverage ${lcov}`)}`;
}

/** The per-test runs a state map needs for its badges and its "Not driven" list. */
function perTestStep(session: Session): string {
  const dir = lcovDir(session);
  const one = `coverage ${dir}/<n>.info --test "<test name>" --at <path:line where it is declared>`;
  return `the state machine needs one coverage run per test: ${command(session, "coverage --reset")}, then for each test run it alone with lcov to ${dir}/<n>.info and ${alsoRun(session, one)}`;
}

/**
 * Whether follow-me may ask for a test run itself. Running the tests runs the branch's code, so on
 * someone else's branch it never asks; the user still can.
 */
function asksForTests(mode: ReviewMode): boolean {
  return mode === "split";
}

/** Whether a reply of the hosted review carries a state map while no run has per-test detail. */
async function mapWantsTests(session: Session, open: Open): Promise<boolean> {
  if (!asksForTests(open.summary.mode) || (session.coverage()?.tests.size ?? 0) > 0) return false;
  const said = await fetchComments(open.port, open.summary);
  return said.some(({ comments }) =>
    comments.some((c) => (c.replies ?? []).some((r) => r.map !== undefined)),
  );
}

function blockedStep(session: Session, version: PlanVersion, cwd: string): string | null {
  return unfinished(session, version)?.blocked === true ? fixStep(session, cwd) : null;
}

/**
 * What an event is quoted from: the shown plan on the diff it was made on, which is not the
 * session's once the branch has moved and the page has not swapped yet.
 */
async function quotingContext(session: Session, version: PlanVersion) {
  const stored = session.plans().find((p) => p.version === version);
  const diff = (stored && (await diffOfPlan(session, stored))) ?? session.diff;
  const verdict = stored && validatePlan(diff, serializePlanFile(stored.file), { frozen: true });
  return { commits: verdict?.ok ? verdict.plan.commits : [], units: diff.units };
}

/** Threads the reviewer spoke last on, so a replaced or forgetful agent still sees them. */
async function sayUnanswered(
  session: Session,
  open: Open,
  printed: readonly ServerEvent[],
): Promise<void> {
  const just = new Set(
    printed.map((e) =>
      e.type === "comment" ? e.comment.id : e.type === "reply" ? e.commentId : null,
    ),
  );
  const owed = await fetchUnanswered(open.port, open.summary, owedIn(session.dir));
  const waiting = owed.filter((id) => !just.has(id));
  if (waiting.length === 0) return;
  const named = waiting.slice(0, 8).join(", ");
  const more = waiting.length > 8 ? ` and ${waiting.length - 8} more` : "";
  say(`no reply yet: ${named}${more}`);
}

/** What is left to say once the cursor's lock is let go: it may take a while. */
type Later = () => Promise<number>;

/**
 * Prints what the reviewer did and returns the exit code, or null when there is nothing to print
 * and the call still has time to wait. `more` says another step follows in this call, which then
 * has the only `next:` line.
 */
async function showNews(
  session: Session,
  open: Open,
  events: readonly ServerEvent[],
  news: readonly ServerEvent[],
  last: boolean,
  cwd: string,
  more = false,
): Promise<number | Later | null> {
  const { port, summary } = open;
  let version = summary.version;
  for (const event of events) if (event.type === "version") version = event.version;
  if (news.length === 0) {
    if (!last) return null;
    await sayUnanswered(session, open, []);
    sayChecks(session, version);
    const listening = wakingAgent() === null ? " to keep listening" : "";
    next(
      blockedStep(session, version, cwd) ??
        (await rewriteStep(session, open)) ??
        (await drawingStep(session, open)) ??
        (await testsStep(session, open)) ??
        during(`${again(session)}${listening}`),
    );
    return 0;
  }
  const ctx = await quotingContext(session, version);
  const ended = news.some((e) => e.type === "ended");
  const done = ended || news.some((e) => e.type === "submitted");
  // The report that follows quotes every comment, so the digest only says what else happened.
  const shown = done ? news.filter((e) => !isCommentEvent(e)) : news;
  process.stdout.write(renderEvents(shown, ctx));
  await postPickup(port, summary, threadsOf(news));
  if (done) {
    say();
    if (ended) {
      const stored = reviewsOf(session).find((r) => r.version === version);
      if (stored !== undefined) return () => finished(session, stored);
    }
    process.stdout.write(await fetchReport(port, summary));
    say();
    if (more) return 0;
    return async () => {
      // It may wait for the split, which must not hold the cursor's lock.
      await sayUnwritten(session, version);
      // A submitted review is still open, and the reviewer may come back to it.
      const stay = !ended && wakingAgent() !== null ? `; page still open: ${again(session)}` : "";
      const porting = command(session, "report --json");
      // An ended review's page is gone, and its draft with it.
      const drafted =
        !ended && summary.mode === "split" && (await draftShown(port, summary).catch(() => false));
      const fixes = drafted ? `; ${UNCOMMITTED}` : "";
      next(`done; the user can port it with ${porting}${fixes}${stay}`);
      return 0;
    };
  }
  await sayUnanswered(session, open, news);
  if (more) return 0;
  sayChecks(session, version);
  if (summary.mode === "split") say(UNCOMMITTED_RULE);
  const answer = 'reply <id> --body "<markdown>" [--diagram file]';
  next(
    blockedStep(session, version, cwd) ??
      (await rewriteStep(session, open)) ??
      (await drawingStep(session, open)) ??
      (await testsStep(session, open)) ??
      (wakingAgent() === null
        ? `${STILL_WORKING}; answer with ${command(session, answer)}, then ${runAgain(session)}`
        : answering(session, answer)),
  );
  return 0;
}

/**
 * Listens to the hosted review for up to --wait seconds and prints what the reviewer did. It
 * returns at once with news, and with the report when the reviewer submitted or ended the review.
 */
async function listen(session: Session, open: Open, args: Args, cwd: string): Promise<number> {
  const agent = wakingAgent();
  if (agent !== null) {
    const fresh = { held: false, quiet: 0, rested: false };
    rememberReview(agent, session.dir, session.anchor.branch, fresh);
  }
  const deadline = Date.now() + waitOf(args, agent) * 1000;
  let since = readCursor(session.dir, open.summary).seq;
  for (;;) {
    const left = Math.max(0, deadline - Date.now());
    const batch = await readLog(open, since, Math.min(left, POLL_MS));
    since = batch.seq;
    if (left > 0 && !hasNews(session.dir, open, batch.events)) continue;
    const shown = await takeNews(session.dir, open, (events, news) =>
      showNews(session, open, events, news, left === 0, cwd),
    );
    if (shown === null) continue;
    const code = typeof shown === "number" ? shown : await shown();
    // Without a background listener, the page holds "listening" until the next call.
    if (agent === null) await postHandoff(open.port, open.summary);
    return code;
  }
}

const WAIT_SECONDS = 7_100;

/** The one line a listener ends on. Only a review that is there is ever named for reading. */
function heardLine(heard: Heard | "stopped" | "rested", place: Place): string {
  const run = (args = "") => `\`${commandFor(place, args)}\``;
  switch (heard) {
    case "news":
      return `news on the page: run ${run()}, then \`${commandOn(place, "wait")}\` in the background again`;
    case "ended":
      return `the review ended: run ${run("report")}`;
    case "checks":
      return `the plan on the page did not pass its checks: run ${run()}`;
    case "quiet":
      return `nothing new yet: start ${run("wait")} in the background again`;
    case "rested":
      return `three listeners heard nothing, so listening stopped. Start no other; ${run()} picks it up when the user is back`;
    case "gone":
      return `the review is no longer on the server: run ${run()}`;
    case "stopped":
      return "the review server was stopped: nothing to listen for. Ask the user before reopening it";
    case "off":
      return "stopped listening";
  }
}

/**
 * The review a `wait` is for: the branch's, or, for a bare one on a branch with none, the only one
 * this agent watches in the repository. Null after saying there is nothing to listen for.
 */
async function reviewToWaitFor(
  cwd: string,
  asked: string | undefined,
  agent: string | null,
): Promise<{ readonly dir: string; readonly place: Place } | null> {
  const dir = await sessionDirOf(cwd, asked);
  const root = dirname(dirname(dir));
  const branch = branchOfSession(dir);
  if (branch !== null) return { dir, place: { root, branch } };
  const others = (agent === null ? [] : reviewsOfAgent(agent)).filter(
    (w) => dirname(dirname(w.dir)) === root && branchOfSession(w.dir) !== null,
  );
  const [only, more] = others;
  if (asked === undefined && only !== undefined && more === undefined) {
    return { dir: only.dir, place: { root, branch: only.branch } };
  }
  const yours = others.map((w) => `\`${commandFor({ root, branch: w.branch }, "wait")}\``);
  const offer = yours.length === 0 ? "" : `. Yours: ${yours.join(", ")}`;
  say(`follow-me: no review of ${asked ?? basename(dir)} here; nothing to listen for${offer}`);
  return null;
}

/**
 * The background listener. It exits as soon as the reviewer does something nobody has read, which
 * wakes the agent, and reads nothing itself: `follow-me` does that.
 */
async function wait(cwd: string, args: Args): Promise<number> {
  const agent = wakingAgent();
  if (args.flags.has("off")) {
    if (agent !== null) forgetAgent(agent);
    say("follow-me: no longer listening for this agent");
    return 0;
  }
  const found = await reviewToWaitFor(cwd, args.values.get("branch"), agent);
  if (found === null) return 0;
  const { dir, place } = found;
  const seconds = timeoutOf(args) ?? WAIT_SECONDS;
  let release = () => {};
  if (agent !== null) {
    rememberReview(agent, dir, place.branch, { held: false, rested: false });
    release = markListening(agent, dir);
  }
  const hostPid = Number(process.env["CLAUDE_PID"]);
  try {
    await currentServer(stateDir());
    const heard = await awaitNews(dir, {
      timeoutMs: seconds * 1000,
      agent,
      hostPid: agent !== null && hostPid > 0 ? hostPid : null,
      restart: async () => reviveApart(dir),
    });
    say(`follow-me: ${heardLine(await settle(heard, dir, place, agent), place)}`);
    return 0;
  } finally {
    release();
  }
}

/** What a listener's result means for the agent, and what it leaves on record. */
async function settle(
  heard: Heard,
  dir: string,
  place: Place,
  agent: string | null,
): Promise<Heard | "stopped" | "rested"> {
  if (heard === "gone") {
    if (latestPlanReviewed(dir)) return "ended";
    // A server that died leaves its record; one stopped on purpose takes it along.
    return readServerRecord(stateDir()) === null ? "stopped" : "gone";
  }
  if (agent === null) return heard;
  if (heard === "news") rememberReview(agent, dir, place.branch, { quiet: 0 });
  if (heard !== "quiet") return heard;
  return (await countQuiet(agent, dir, place.branch)) ? "rested" : "quiet";
}

/**
 * Restarts a dead review server from a short-lived child, so the server is nobody's child when the
 * harness ends the listener along with what it started.
 */
function reviveApart(dir: string): void {
  const script = process.argv[1];
  if (script === undefined) return;
  const args = [...process.execArgv, script, "server", "revive", "--dir", dir];
  spawnSync(process.execPath, args, { stdio: "ignore", timeout: REVIVE_MS });
}

const REVIVE_MS = 20_000;

/** The hooks the skill carries for Claude Code. Never fails the turn it runs in. */
async function hook(): Promise<number> {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    const answer = await guardStop(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (answer !== null) say(answer);
  } catch (error) {
    console.error(`follow-me hook: ${error instanceof Error ? error.message : error}`);
  }
  return 0;
}

/**
 * The agent's one command. Each call does the next thing that is missing and returns: it writes
 * the prompt, reports a bad draft, applies and opens the review, then listens to the reviewer
 * and hands back the report once the review is submitted.
 */
async function entry(cwd: string, args: Args): Promise<number> {
  syncSkills(homedir(), say);
  const session = await openFresh(cwd, args);
  if (session.ahead) {
    say(
      `${session.anchor.branch} has new commits, and the page still shows the working tree. ` +
        "Do not commit: the user commits the draft from the page.",
    );
  }
  const hosted = (await openOnServer(session, null)) ?? (await revive(session));
  // Where the agent listens in the background, the listening lines below say what to fix.
  if ((await resume(session, hosted, args)) === "fix" && wakingAgent() === null) {
    next(fixStep(session, cwd));
    return 1;
  }
  const mode = hosted?.summary.mode ?? (await entryMode(session, args));
  const moved = await sinceLastPlan(session);
  if (moved !== null) {
    let submitted = false;
    // What the reviewer said must not wait for the new plan.
    if (hosted !== null) {
      await takeNews(session.dir, hosted, async (events, news) => {
        submitted = news.some((e) => e.type === "submitted" || e.type === "ended");
        if (news.length === 0) return null;
        return showNews(session, hosted, events, news, false, cwd, true);
      });
    }
    const handed = evolveHandoff(session, cwd, mode, args, moved, hosted !== null, submitted);
    if (handed !== null) return handed;
    if (hosted !== null) return swapOpenPage(session, hosted, args, cwd, submitted);
  }
  if (hosted !== null) {
    return (await takeFix(session, hosted, args, cwd)) ?? listen(session, hosted, args, cwd);
  }

  const state = draftState(session);
  if (state.kind === "invalid") {
    next(`fix the draft, then ${runAgain(session)}`);
    return 1;
  }
  const done = reviewedPlan(session);
  if (state.kind === "valid") {
    const reviewed = reviewsOf(session).find(
      (r) => session.plans().find((p) => p.version === r.version)?.hash === state.prepared.hash,
    );
    if (reviewed !== undefined) return finished(session, reviewed);
  } else if (done !== null) {
    return finished(session, done);
  }

  const detached = { ...args, flags: new Set([...args.flags, "detach"]) };
  let result: Hosted;
  let outcome: Outcome = "ok";
  if (state.kind === "valid") {
    ({ hosted: result, outcome } = await openThenCheck(session, mode, detached, state));
  } else {
    const prepared = mode === "walk" ? walkablePlan(session) : null;
    if (prepared === null) return promptHandoff(session, cwd, mode, args);
    result = await hostReview(session, mode, detached, async () => prepared, reportSaved);
  }
  if (result.kind !== "elsewhere") return exitCode(result);
  // The checks take a while, long enough for the reviewer to have ended a small review.
  if (!(await stillHosted(result.port, result.summary))) {
    const stored = reviewsOf(session).find((r) => r.version === result.summary.version);
    if (stored !== undefined) return finished(session, stored);
  }
  if (asksForTests(mode) && session.coverage() === null) next(coverageStep(session));
  if (outcome === "fix" && wakingAgent() === null) {
    next(fixStep(session, cwd));
    return 1;
  }
  if (wakingAgent() === null)
    say("follow-me is interactive: keep running it until it prints the report");
  return listen(session, result, args, cwd);
}

/** Opens the session, re-extracting instead of failing when the branch moved or --base changed. */
async function openFresh(cwd: string, args: Args): Promise<Session> {
  const opts = sessionOpts(args);
  try {
    const session = await openSession(cwd, opts);
    const rebased = opts.base !== undefined && opts.base !== session.anchor.baseRef;
    return rebased ? await extractSession(cwd, opts) : session;
  } catch (error) {
    if (!(error instanceof BranchMovedError)) throw error;
    const session = await extractSession(cwd, opts);
    say(`${session.anchor.branch} moved, re-extracted at ${short(session.anchor.tip)}`);
    return session;
  }
}

/** The latest frozen plan if it still fits the diff, else a valid draft frozen now. Silent. */
function walkablePlan(session: Session): Prepared | null {
  const lastReview = session.lastReview();
  const stored = session.plans().at(-1);
  if (stored !== undefined) {
    const verdict = validatePlan(session.diff, serializePlanFile(stored.file), {
      lastReview,
      frozen: true,
    });
    if (verdict.ok) return { version: stored.version, plan: verdict.plan };
  }
  let draft: unknown;
  try {
    draft = session.readDraft();
  } catch (error) {
    if (error instanceof SessionFileError) return null;
    throw error;
  }
  const verdict = validatePlan(session.diff, draft, { lastReview });
  return verdict.ok ? { version: session.freeze(verdict.plan), plan: verdict.plan } : null;
}

/** The old name of review; it prints one line saying so and goes on. */
async function walk(cwd: string, args: Args): Promise<number> {
  console.error("follow-me: walk is now review; running review");
  return review(cwd, args);
}

async function walkPlan(session: Session, args: Args): Promise<Prepared | null> {
  const latest = walkablePlan(session);
  if (latest === null) {
    say(`no plan for ${session.anchor.branch} yet.`);
    say("Have a coding agent follow the prompt, then review again:");
    say(`  follow-me prompt --walk${branchFlag(args)}`);
    say(`  follow-me review${branchFlag(args)}`);
    return null;
  }
  return alreadyReviewed(session, latest.version, args) ? null : latest;
}

/** The consolidated report of a saved review, or null after saying why it cannot be rendered. */
async function renderStored(
  session: Session,
  stored: StoredReview,
  format: "markdown" | "json" = "markdown",
): Promise<string | null> {
  const plan = session.plans().find((p) => p.version === stored.version);
  if (plan === undefined) {
    console.error(`follow-me: review v${stored.version} refers to a plan that is missing`);
    return null;
  }
  const verdict = validatePlan(session.diff, serializePlanFile(plan.file), { frozen: true });
  if (!verdict.ok) {
    console.error(`follow-me: plan v${plan.version} no longer fits ${session.anchor.branch}`);
    return null;
  }
  // Later plans answer this review's questions.
  const responses = session
    .plans()
    .filter((p) => p.version > stored.version)
    .flatMap((p) => p.file.responses);
  const { carried } = stored.review;
  const said = reviewsOf(session)
    .filter((r) => r.version <= stored.version)
    .map((r) => r.review);
  const earlier =
    carried === undefined
      ? {}
      : {
          earlier: {
            comments: sessionComments(carried, said),
            concerns: stored.review.carriedConcerns ?? [],
          },
        };
  const coverage = await coverageAt(session.root, session.dir, session.anchor.tip);
  const shown = shownPlan(session, stored.version);
  const review = { ...stored.review, comments: stored.review.comments.map(shown.place) };
  const opts = {
    branch: session.anchor.branch,
    responses,
    ...earlier,
    ...(coverage === null ? {} : { coverage }),
  };
  if (format === "json") {
    const items = reportItems(review, shown.commits, shown.diff.units, opts);
    return `${JSON.stringify(items, null, 2)}\n`;
  }
  return renderReport(review, shown.commits, shown.diff.units, opts);
}

/**
 * The report of the hosted review as it stands, else of the latest one that ended. --json lists
 * the items to carry to a merge request; --markdown, the default, reads as the agent's to-do.
 * --walk keeps reading only reviewer-mode reviews, as `feedback --walk` did.
 */
async function report(cwd: string, args: Args, walkOnly = false): Promise<number> {
  if (args.flags.has("json") && args.flags.has("markdown")) {
    throw new UsageError("--json and --markdown cannot be used together");
  }
  const session = await openSession(cwd, sessionOpts(args));
  const format = args.flags.has("json") ? "json" : "markdown";
  const open = walkOnly ? null : await openOnServer(session, null);
  if (open !== null) {
    const text = await fetchReport(open.port, open.summary, format);
    process.stdout.write(
      format === "json" ? `${JSON.stringify(JSON.parse(text), null, 2)}\n` : text,
    );
    return 0;
  }
  const ended = (walkOnly ? session.walkReviews() : reviewsOf(session)).sort((a, b) =>
    a.review.endedAt.localeCompare(b.review.endedAt),
  );
  const stored = ended.at(-1);
  if (stored === undefined) {
    console.error("follow-me: no review is open and none has ended; run `follow-me review` first");
    return 1;
  }
  const text = await renderStored(session, stored, format);
  if (text === null) return 1;
  process.stdout.write(text);
  return 0;
}

const COVERAGE_USAGE =
  "usage: follow-me coverage <lcov> [--test <id> [--at <path:line>]] [--reset]\n       follow-me coverage --reset\n--at is the path:line where the test is declared";

/**
 * Records the lcov of a test run the agent made at the tip in the session's coverage.json and
 * prints how much of the branch's changed code it ran. follow-me never runs the tests itself.
 */
async function coverage(cwd: string, args: Args): Promise<number> {
  const [file, extra] = args.positionals;
  const id = args.values.get("test");
  const atArg = args.values.get("at");
  const reset = args.flags.has("reset");
  if (file === undefined && reset && id === undefined && atArg === undefined) {
    const session = await openFresh(cwd, args);
    session.clearCoverage();
    say("coverage cleared; the next run starts fresh");
    return 0;
  }
  if (file === undefined || extra !== undefined) throw new UsageError(COVERAGE_USAGE);
  if (atArg !== undefined && id === undefined) {
    throw new UsageError(`--at needs --test\n${COVERAGE_USAGE}`);
  }
  // Opening the session refuses a linked or committed .follow-me/, where lcov files usually are,
  // before a parse error below could quote one.
  const session = await openFresh(cwd, args);
  let text: string;
  try {
    text = readFileSync(resolve(cwd, file), "utf8");
  } catch {
    throw new UsageError(`cannot read ${file}`);
  }
  const records = parseLcov(text);
  const { tip } = session.anchor;
  const place = tipPlacer(session.root, cwd, await pathsAt(session.root, tip));
  const run = runOf(records, place);
  if (run.files.size === 0) {
    throw new CoverageError(
      `none of the ${plural(new Set(records.map((r) => r.path)).size, "file")} in ${file} is in ${session.anchor.branch} at the tip; run follow-me coverage from the directory the tests ran in`,
    );
  }
  const changed = await pathsChanged(session.root, tip, null);
  const differ = [...run.files.keys()].filter((p) => changed.has(p));
  if (differ.length > 0) {
    throw new CoverageError(
      `coverage must be taken on the tip; these files differ: ${differ.map(asText).join(", ")}`,
    );
  }
  let test: NamedTest | undefined;
  if (id !== undefined) {
    const at = atArg === undefined ? undefined : parseLocArg(atArg, place);
    if (typeof at === "string") throw new UsageError(at);
    const preview = at === undefined ? undefined : await testPreview(session, at);
    test = {
      id,
      ...(at === undefined ? {} : { at }),
      ...(preview === undefined ? {} : { preview }),
    };
  }
  const takenAt = new Date().toISOString();
  const recorded = recordRun(reset ? null : session.coverage(), run, {
    tip,
    takenAt,
    ...(test === undefined ? {} : { test }),
  });
  session.writeCoverage(recorded);
  const open = await openOnServer(session, null);
  if (open !== null) await postCoverage(open.port, open.summary);
  const { covered, executable } = totalOf(
    changedLines(session.diff.units, recorded.files).values(),
  );
  const total = `coverage for ${plural(recorded.files.size, "file")} at ${short(tip)}; ${covered} of ${executable} changed lines covered`;
  if (test === undefined) say(total);
  else {
    // A per-test run adds to what is on record, so its own share is said apart from the total.
    const own = totalOf(changedLines(session.diff.units, run.files).values()).covered;
    const branches = changedBranchesTaken(session.diff.units, run.files);
    say(
      `recorded test ${JSON.stringify(test.id)}: ${plural(own, "changed line")}, ${branches === 1 ? "1 branch" : `${branches} branches`}`,
    );
    say(`running total of ${plural(recorded.tests.size, "test")}: ${total}`);
  }
  if (test === undefined && open !== null && (await mapWantsTests(session, open))) {
    next(`${perTestStep(session)}; then ${again(session)}`);
  }
  return 0;
}

/**
 * Up to PREVIEW_LINES tip lines from where a test starts, when the branch leaves its file alone:
 * the page shows the branch's own files from the plan, and the others need this to peek.
 */
async function testPreview(session: Session, at: Loc): Promise<readonly string[] | undefined> {
  const changed = new Set([...session.diff.units.values()].map((u) => u.path));
  if (changed.has(at.path)) return undefined;
  const bytes = (await blobsAt(session.root, session.anchor.tip, [at.path])).get(at.path) ?? "";
  return splitLines(bytes)
    .slice(at.start - 1, at.start - 1 + PREVIEW_LINES)
    .map((line) => asText(line.replace(/\r?\n$/, "")));
}

/** The old name of report. */
async function feedback(cwd: string, args: Args): Promise<number> {
  console.error("follow-me: feedback is now report; printing the same");
  return report(cwd, args, args.flags.has("walk"));
}

function isCommentEvent(event: ServerEvent): boolean {
  return event.type === "comment" || event.type === "comment-updated";
}

const DEFAULT_WATCH_SECONDS = 90;

/** An agent that forgot `--branch` is pointed at its own review, never told to start one. */
function notOpen(session: Session): number {
  const agent = wakingAgent();
  const yours = (agent === null ? [] : reviewsOfAgent(agent))
    .filter((w) => dirname(dirname(w.dir)) === session.root && w.dir !== session.dir)
    .map((w) => `--branch ${shellWord(w.branch)}`);
  const hint =
    yours.length === 0 ? "run `follow-me review` first" : `yours takes ${yours.join(" or ")}`;
  console.error(`follow-me: ${session.anchor.branch} is not open on the review server; ${hint}`);
  return 1;
}

/**
 * Waits for the reviewer to do something on the hosted page and prints it. Exits 0 with the first
 * batch, or 2 with nothing at the timeout. The log is the server's, so nothing is read from files.
 */
async function watch(cwd: string, args: Args): Promise<number> {
  const session = await openSession(cwd, sessionOpts(args));
  const open = (await openOnServer(session, null)) ?? (await revive(session));
  if (open === null) return notOpen(session);
  const sinceRaw = args.values.get("since");
  let since = sinceRaw === undefined ? 0 : Number(sinceRaw);
  if (!Number.isInteger(since) || since < 0) {
    throw new UsageError(`--since ${sinceRaw} is not an event number`);
  }
  // Comments are quoted as the plan they were made on wrote them; a swap changes which that is.
  let version = open.summary.version;
  const quoting = (events: readonly ServerEvent[]) => {
    for (const event of events) if (event.type === "version") version = event.version;
    const shown = shownPlan(session, version);
    return { commits: shown.commits, units: shown.diff.units };
  };
  if (args.flags.has("follow")) {
    let ended = false;
    await followEvents(open.port, open.summary, since, (event) => {
      if (event.type === "ended") ended = true;
      const ctx = quoting([event]);
      if (!isNews(event)) return;
      if (args.flags.has("json")) say(JSON.stringify(event));
      else process.stdout.write(renderEvents([event], ctx));
    });
    if (ended) return 0;
    console.error("follow-me: the event stream closed before the review ended");
    return 1;
  }
  const deadline = Date.now() + (timeoutOf(args) ?? DEFAULT_WATCH_SECONDS) * 1000;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) {
      console.error(`follow-me: nothing new on the review page since event ${since}`);
      return 2;
    }
    const batch = await pollEvents(open.port, open.summary, since, Math.min(left, POLL_MS));
    since = batch.seq;
    const ctx = quoting(batch.events);
    const news = batch.events.filter(isNews);
    if (news.length === 0) continue;
    if (args.flags.has("json")) for (const event of news) say(JSON.stringify(event));
    else {
      process.stdout.write(renderEvents(news, ctx));
      next(
        news.some((e) => e.type === "ended")
          ? command(session, "report")
          : `${command(session, "reply <comment> --body <text>")}, or write a new draft and apply; then ${alsoRun(session, `watch --since ${since}`)}`,
      );
    }
    return 0;
  }
}

/** Posts the agent's answer under a comment on the hosted page. */
async function reply(cwd: string, args: Args): Promise<number> {
  const [commentId, extra] = args.positionals;
  const diagram = diagramOf(args);
  // A diagram can be the whole answer, as when it answers an accepted offer.
  const body = args.values.get("body") ?? (diagram === undefined ? undefined : "");
  if (commentId === undefined || extra !== undefined || body === undefined) {
    throw new UsageError(REPLY_USAGE);
  }
  const mapFile = args.values.get("map");
  if (mapFile !== undefined && diagram === undefined) {
    throw new UsageError(
      `--map needs --diagram, the state diagram it ties to code\n${REPLY_USAGE}`,
    );
  }
  const session = await openSession(cwd, sessionOpts(args));
  const map = mapFile === undefined ? undefined : await readMap(session, mapFile, diagram);
  const open = await openOnServer(session, null);
  if (open === null) return notOpen(session);
  const refs = await bodyRefs(session, open.summary.version, body);
  const id = await postReply(open.port, open.summary, commentId, {
    author: "agent",
    body,
    ...(diagram === undefined ? {} : { diagram }),
    ...(map === undefined ? {} : { map }),
    ...(refs.length === 0 ? {} : { refs }),
  });
  markOwed(session.dir, commentId, args.flags.has("interim"));
  say(`replied ${id} to ${commentId}`);
  const untested = (session.coverage()?.tests.size ?? 0) === 0;
  if (map !== undefined && untested && asksForTests(open.summary.mode)) {
    next(then(`${perTestStep(session)}; then ${again(session)}`));
  } else next(then(again(session)));
  return 0;
}

const SUGGEST_USAGE = `usage: follow-me suggest <requestId> --as shorter|plainer|why [file]
       follow-me suggest <requestId> --as <version> --fail <reason>
  The file, or stdin, holds one message as it should read.`;

async function textOf(cwd: string, file: string | undefined): Promise<string> {
  if (file !== undefined && file !== "-") return readFileSync(resolve(cwd, file), "utf8");
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * The version a `suggest` call sends. It is plain text, since a shell command holding JSON is one
 * an agent's harness may stop to ask about.
 */
async function suggestion(cwd: string, file: string | undefined, args: Args): Promise<unknown> {
  const as = args.values.get("as");
  if (!isSuggestionKey(as)) throw new UsageError(SUGGEST_USAGE);
  const fail = args.values.get("fail");
  return { [as]: fail === undefined ? await textOf(cwd, file) : { failed: fail } };
}

async function suggest(cwd: string, args: Args): Promise<number> {
  const [requestId, file, extra] = args.positionals;
  if (requestId === undefined || extra !== undefined) throw new UsageError(SUGGEST_USAGE);
  const options = await suggestion(cwd, file, args);
  const session = await openSession(cwd, sessionOpts(args));
  const open = await openOnServer(session, null);
  if (open === null) return notOpen(session);
  const { accepted, refused, missing } = await postSuggestion(
    open.port,
    open.summary,
    requestId,
    options,
  );
  for (const key of accepted) say(`sent ${key}`);
  for (const [key, reason] of Object.entries(refused)) say(`refused ${key}: ${reason}`);
  if (missing.length === 0) next(then(again(session)));
  else next(`send ${missing.join(", ")} with ${command(session, `suggest ${requestId}`)}`);
  return Object.keys(refused).length === 0 ? 0 : 1;
}

const REPLY_USAGE = `usage: follow-me reply <commentId> --body <text> [--diagram <file> [--map <file>]]
       follow-me reply <commentId> --diagram <file> [--map <file>] [--body <text>]
  --interim says the answer is still to come, so the thread stays in the reminders`;

/** A map path as git names it: the JSON's UTF-8 text as the bytes git prints, read as latin1. */
function repoPathOf(typed: string): RepoPath {
  const path = Buffer.from(typed, "utf8").toString("latin1");
  if (!isRepoPath(path)) throw new UsageError(`${typed} is not a repo path`);
  return path;
}

/**
 * --map's JSON, checked against the tip: every place is a file there and within its lines. Every
 * bad entry is named at once, so one fix round is enough.
 */
async function readMap(
  session: Session,
  file: string,
  diagram: string | undefined,
): Promise<StateMap> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new UsageError(
      `cannot read ${file} as JSON: ${error instanceof Error ? error.message : error}`,
    );
  }
  const typed = parseStateMap(raw, diagram);
  if (typeof typed === "string") throw new UsageError(`${file}: ${typed}`);
  const at = (loc: Loc): Loc => ({ ...loc, path: repoPathOf(loc.path) });
  const map: StateMap = {
    states: Object.fromEntries(
      Object.entries(typed.states).map(([name, locs]) => [name, locs.map(at)]),
    ),
    ...(typed.transitions === undefined
      ? {}
      : { transitions: typed.transitions.map((t) => ({ ...t, at: t.at.map(at) })) }),
  };
  const { root, anchor } = session;
  const named = [
    ...Object.values(map.states).flat(),
    ...(map.transitions ?? []).flatMap((t) => t.at),
  ].map((loc) => loc.path);
  const tip = await pathsAt(root, anchor.tip);
  const present = [...new Set(named)].filter((p) => tip.has(p));
  const lines = new Map(
    [...(await blobsAt(root, anchor.tip, present))].map(([p, bytes]) => [
      p,
      splitLines(bytes).length,
    ]),
  );
  const problems = mapOffTip(map, lines, asText);
  if (problems.length > 0) throw new UsageError(`${file}:\n  ${problems.join("\n  ")}`);
  return map;
}

/**
 * The refs --body writes, resolved against plan `version` and the tip. Every one that does not
 * resolve is named at once, as --map's are.
 */
async function bodyRefs(
  session: Session,
  version: PlanVersion,
  body: string,
): Promise<readonly CodeRef[]> {
  const specs = refsIn(body);
  if (specs.length === 0) return [];
  const { root } = session;
  const shown = shownPlan(session, version);
  const { diff } = shown;
  const otherChanged = new Set(
    [...diff.units.values()].flatMap((u) => (diff.textFiles.has(u.path) ? [] : [u.path])),
  );
  const asked = [...new Set(specs.map((s) => repoPathOfTyped(s.path)))].filter(
    (p): p is RepoPath => isRepoPath(p) && !diff.textFiles.has(p) && !otherChanged.has(p),
  );
  const tip = asked.length === 0 ? new Set<RepoPath>() : await pathsAt(root, diff.tip);
  const present = asked.filter((p) => tip.has(p));
  const unchanged = new Map(
    [...(await blobsAt(root, diff.tip, present))].map(([p, bytes]) => [p, splitLines(bytes)]),
  );
  const { refs, problems } = resolveRefs(specs, {
    tip: diff.tip,
    textFiles: diff.textFiles,
    otherChanged,
    unchanged,
    commits: shown.commits,
    version,
  });
  if (problems.length > 0) {
    throw new UsageError(
      `--body points at code that does not resolve:\n  ${problems.join("\n  ")}`,
    );
  }
  return refs;
}

/** The Mermaid source in --diagram's file, or undefined without the flag. */
function diagramOf(args: Args): string | undefined {
  const file = args.values.get("diagram");
  if (file === undefined) return undefined;
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new UsageError(`cannot read ${file}: ${error instanceof Error ? error.message : error}`);
  }
}

/** "3" or "2-5" as the change indices they name. */
function parseLineRange(raw: string): number[] {
  const m = /^(\d+)(?:-(\d+))?$/.exec(raw);
  const from = Number(m?.[1]);
  const to = Number(m?.[2] ?? m?.[1]);
  if (m === null || to < from) {
    throw new UsageError(`--lines ${raw} is not a change line or a range like 2-5`);
  }
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/**
 * Where an explanation points: --unit with --lines names change lines of a hunk, as the prompt
 * numbers them, and the page marks their rows. --commit alone is the commit itself; nothing is
 * the whole plan. Commits count from 1, as the prompt prints them.
 */
function explainTarget(
  session: Session,
  version: PlanVersion,
  args: Args,
): Pick<Comment, "anchor" | "context"> {
  const commitRaw = args.values.get("commit");
  const unitRaw = args.values.get("unit");
  const linesRaw = args.values.get("lines");
  if (linesRaw !== undefined && unitRaw === undefined) {
    throw new UsageError("--lines needs --unit");
  }
  if (commitRaw === undefined && unitRaw === undefined) {
    return { anchor: { kind: "plan" }, context: { commitMessage: "", path: null } };
  }
  const { commits, diff } = shownPlan(session, version);
  if (commits.length === 0) {
    throw new UsageError(`plan v${version} no longer fits ${session.anchor.branch}`);
  }
  const unit = unitRaw === undefined || !isUnitId(unitRaw) ? undefined : diff.units.get(unitRaw);
  if (unitRaw !== undefined && unit === undefined) {
    throw new UsageError(`--unit ${unitRaw} is not a unit of this branch`);
  }
  let index = -1;
  if (commitRaw !== undefined) {
    index = Number(commitRaw) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= commits.length) {
      throw new UsageError(`--commit ${commitRaw} is not one of the ${commits.length} commits`);
    }
  } else {
    index = commits.findIndex((c) => c.refs.some((r) => r.unit === unit?.id));
  }
  const commit = commits[index];
  if (commit === undefined) throw new UsageError(`no commit of plan v${version} takes ${unitRaw}`);
  if (unit === undefined) {
    return {
      anchor: { kind: "message", commit: index },
      context: { commitMessage: commit.message, path: null },
    };
  }
  const ref = commit.refs.find((r) => r.unit === unit.id);
  if (ref === undefined) throw new UsageError(`commit ${index + 1} does not take ${unit.id}`);
  const context = { commitMessage: commit.message, path: unit.path };
  if (linesRaw === undefined) {
    return { anchor: { kind: "hunk", unit: unit.id, commit: index, changes: null }, context };
  }
  if (unit.kind !== "hunk")
    throw new UsageError(`--lines needs a text hunk, ${unit.id} is not one`);
  const changes = parseLineRange(linesRaw);
  const taken = ref.select.kind === "lines" ? ref.select.changes : null;
  for (const n of changes) {
    if (n >= unit.changeCount || (taken !== null && !taken.includes(n))) {
      throw new UsageError(`commit ${index + 1} does not take change line ${n} of ${unit.id}`);
    }
  }
  const rows = unit.body.flatMap((line, offset) =>
    line.op !== " " && changes.includes(line.change) ? [{ line, offset }] : [],
  );
  const offsets = rows.map((r) => r.offset);
  const ids = idsOfUnit(unit);
  return {
    anchor: {
      kind: "hunk",
      unit: unit.id,
      commit: index,
      changes,
      offsets,
      // Lines of a draft are followed by their rows while saves replace the unit.
      ...(ids === undefined ? {} : rowsAround(ids, offsets)),
    },
    context: {
      ...context,
      lines: rows.map(({ line }) => `${line.op}${line.text.replace(/\r?\n$/, "")}`),
    },
  };
}

/** Starts a thread on the hosted page: the agent explains before anyone asks. */
async function explain(cwd: string, args: Args): Promise<number> {
  const body = args.values.get("body");
  if (body === undefined || args.positionals.length > 0) {
    throw new UsageError(
      "usage: follow-me explain [--commit <n>] [--unit <id>] [--lines <a-b>] --body <text> [--diagram <file>]",
    );
  }
  const diagram = diagramOf(args);
  const session = await openSession(cwd, sessionOpts(args));
  const open = await openOnServer(session, null);
  if (open === null) return notOpen(session);
  const target = explainTarget(session, open.summary.version, args);
  const refs = await bodyRefs(session, open.summary.version, body);
  const id = await postComment(open.port, open.summary, {
    ...target,
    body,
    author: "agent",
    ...(diagram === undefined ? {} : { diagram }),
    ...(refs.length === 0 ? {} : { refs }),
  });
  say(`explained ${id}`);
  next(then(again(session)));
  return 0;
}

const SHOW_USAGE = "usage: follow-me show <h_…|c_…|k_…|path:a[-b][@<commit>|@base]|name>";

/** Every comment the session has, with the plan version it was made on: live ones first. */
async function knownComments(
  session: Session,
): Promise<{ version: PlanVersion; comments: readonly Comment[] }[]> {
  const open = await openOnServer(session, null);
  const live = open === null ? [] : await fetchComments(open.port, open.summary);
  const saved = [
    session.priorReview("split", null),
    session.priorReview("walk", null),
    ...reviewsOf(session).map((r) => r.review),
  ].flatMap((r) => (r === null ? [] : [{ version: r.planVersion, comments: r.comments }]));
  return [...live, ...saved];
}

const SHOW_MARGIN = 3;

/**
 * The lines around path:a-b as commit `at` of the latest plan writes the file (1-based), the
 * base, or the tip when `at` is null. Read from the plan, so it works before any apply.
 */
function showLines(session: Session, raw: string): string {
  const latest = session.plans().at(-1);
  const shown = latest === undefined ? null : shownPlan(session, latest.version);
  const spec = parseRefText(raw);
  if (spec === null) throw new UsageError(SHOW_USAGE);
  const { path: typed, start, end, at } = spec;
  if (end < start) throw new UsageError(`${raw} ends before it starts`);
  const path = Buffer.from(typed, "utf8").toString("latin1");
  const diff = shown?.diff ?? session.diff;
  const file = [...diff.textFiles.values()].find((f) => f.path === path);
  if (file === undefined) {
    return `${typed} is not a text file this branch changes; it reads the same in every commit, so read it from the working tree\n`;
  }
  let text: string | null;
  let label: string;
  if (at === null) {
    text = file.tip?.bytes ?? null;
    label = "the tip";
  } else if (at === "base") {
    text = file.base === null ? null : file.base.lines.join("");
    label = "the base";
  } else {
    const commits = shown?.commits ?? [];
    const n = at;
    if (n < 1 || n > commits.length) {
      throw new UsageError(`@${at} is not one of the ${commits.length} commits of the plan`);
    }
    text = file.base === null ? null : file.base.lines.join("");
    for (const commit of commits.slice(0, n)) {
      for (const change of commit.changes) {
        if (change.path !== path) continue;
        text = change.op === "write" ? change.bytes : null;
      }
    }
    const drafted = shown?.textAt(file.path, n);
    if (drafted !== undefined) text = drafted;
    label = `commit ${n}`;
  }
  if (text === null) return `${typed} does not exist in ${label}\n`;
  const lines = text.split("\n").map(asText);
  if (lines.at(-1) === "") lines.pop();
  if (start < 1 || end > lines.length) {
    return `${typed} has ${plural(lines.length, "line")} in ${label}\n`;
  }
  const from = Math.max(1, start - SHOW_MARGIN);
  const to = Math.min(lines.length, end + SHOW_MARGIN);
  const width = String(to).length;
  const rows = lines.slice(from - 1, to).map((l, i) => {
    const n = from + i;
    return `${n >= start && n <= end ? ">" : " "} ${String(n).padStart(width)}  ${l}`;
  });
  const span = end > start ? `${start}-${end}` : `${start}`;
  return `${typed}:${span} in ${label}\n${rows.join("\n")}\n`;
}

/** Expands a ref the agent was given to the lines and thread it names, so no file read is needed. */
async function showRef(cwd: string, args: Args): Promise<number> {
  const [ref, extra] = args.positionals;
  if (ref === undefined || extra !== undefined) throw new UsageError(SHOW_USAGE);
  const session = await openSession(cwd, sessionOpts(args));
  const latest = session.plans().at(-1);
  const { units } = latest === undefined ? session.diff : shownPlan(session, latest.version).diff;
  if (isUnitId(ref)) {
    const unit = units.get(ref);
    if (unit === undefined) {
      throw new UsageError(`${ref} is not a unit of the branch now; its hunk changed`);
    }
    const commits = latest === undefined ? [] : projectedCommits(session, latest.version);
    process.stdout.write(renderShownUnit(unit, units, commits));
    return 0;
  }
  if (/^c_[a-z2-7]{6}$/.test(ref) && isCommentId(ref)) {
    for (const { version, comments } of await knownComments(session)) {
      const comment = comments.find((c) => c.id === ref);
      if (comment === undefined) continue;
      const shown = shownPlan(session, version);
      const ctx = { commits: shown.commits, units: shown.diff.units };
      process.stdout.write(renderShownComment(shown.place(comment), ctx, version));
      return 0;
    }
    throw new UsageError(`no comment ${ref} in this session`);
  }
  if (isConcernId(ref)) {
    for (const plan of session.plans().toReversed()) {
      const commits = projectedCommits(session, plan.version);
      for (const commit of commits) {
        const concern = commit.concerns?.find((k) => k.id === ref);
        if (concern === undefined) continue;
        process.stdout.write(renderShownConcern(concern, commit.index, { commits, units }));
        return 0;
      }
    }
    throw new UsageError(`no concern ${ref} in a plan that fits the branch`);
  }
  if (isIdentifier(ref)) {
    const commits = latest === undefined ? [] : projectedCommits(session, latest.version);
    const index = definitionIndex(session.root, session.diff.tip, units, commits);
    process.stdout.write(renderShownDefinitions(ref, await index.lookup(ref, null)));
    return 0;
  }
  process.stdout.write(showLines(session, ref));
  return 0;
}

function describeLock(lock: LockState): string {
  if (lock.kind === "free") return "free";
  const who = `pid ${lock.pid} (follow-me ${lock.command})`;
  return lock.kind === "held"
    ? `held by ${who}`
    : `stale, ${who} is gone; follow-me clean removes it`;
}

/** The URL of this session on the user's server, when that server is what holds its lock. */
async function hostedPage(session: Session, holder: number): Promise<string | null> {
  const live = await findServer(stateDir());
  if (live === null || live.pid !== holder) return null;
  const id = sessionIdOf(session.dir);
  const open = (await listSessions(live.port)).find((s) => s.id === id);
  return open === undefined ? null : sessionUrl(live.port, open);
}

async function serverCommand(argv: readonly string[]): Promise<number> {
  const [verb, ...rest] = argv;
  const home = stateDir();
  switch (verb) {
    case "status": {
      parseArgs(rest, {});
      const live = await findServer(home);
      if (live === null) {
        say("no server running");
        return 0;
      }
      say(`server pid ${live.pid} at http://127.0.0.1:${live.port}/ since ${live.startedAt}`);
      const sessions = await listSessions(live.port);
      if (sessions.length === 0) say("  no sessions");
      for (const s of sessions) {
        const what = s.mode === "walk" ? "walk" : "review";
        say(
          `  ${sessionUrl(live.port, s)}  ${s.branch} ${what} of plan v${s.version}, ${plural(s.comments, "comment")}  ${s.repo}`,
        );
      }
      return 0;
    }
    case "stop": {
      parseArgs(rest, {});
      const stopped = await stopServer(home);
      say(stopped === null ? "no server running" : `stopped server pid ${stopped.pid}`);
      return 0;
    }
    // What a listener runs after its server died; not meant to be typed.
    case "revive": {
      const dir = parseArgs(rest, { values: ["dir"] }).values.get("dir");
      if (dir === undefined) throw new UsageError("server revive needs --dir");
      await revive(await openSessionAt(dir));
      return 0;
    }
    // What `--detach` runs in the background; not meant to be typed.
    case "run": {
      const started = await startOrAttach(home, portOf(parseArgs(rest, { values: ["port"] })), say);
      if (started.kind === "attached") {
        say(`a follow-me server already runs on port ${started.port}`);
        return 0;
      }
      say(`follow-me server: ${started.host.url}`);
      await started.host.closed;
      return 0;
    }
    case "--help":
    case "-h":
      throw new HelpRequested();
    default:
      throw new UsageError("usage: follow-me server status|stop");
  }
}

async function status(cwd: string): Promise<number> {
  const session = await openSession(cwd);
  const { anchor, diff } = session;
  const plans = session.plans();
  const reviews = session.reviews().filter((r) => r.review.mode === "split");
  const walks = session.walkReviews();
  say(`${anchor.branch} ${short(anchor.tip)} onto ${anchor.baseRef} ${short(anchor.base)}`);
  say(`writes to: ${splitBranch(session)}`);
  const lock = session.lockState();
  say(`lock: ${describeLock(lock)}`);
  const page = lock.kind === "held" ? await hostedPage(session, lock.pid) : null;
  if (page !== null) say(`review page: ${page}`);
  say(`units: ${plural(diff.units.size, "unit")}`);
  let hasDraft = true;
  try {
    session.readDraft();
  } catch (error) {
    if (!(error instanceof SessionFileError)) throw error;
    hasDraft = false;
  }
  say(`draft: ${hasDraft ? relative(cwd, session.draftPath) : "none"}`);
  say(`plans: ${plans.map((p) => `v${p.version}`).join(", ") || "none"}`);
  const lastReview = reviews.at(-1);
  if (lastReview === undefined) say("reviews: none");
  else {
    const answered = new Set(
      plans
        .filter((p) => p.version > lastReview.version)
        .flatMap((p) => p.file.responses.map((r) => r.comment)),
    );
    const open = lastReview.review.comments.filter((c) => !answered.has(c.id)).length;
    say(
      `reviews: ${reviews.map((r) => `v${r.version}`).join(", ")} (latest has ${plural(lastReview.review.comments.length, "comment")}, ${open} open)`,
    );
  }
  if (walks.length > 0) {
    const latest = walks.at(-1)?.review.comments.length ?? 0;
    say(
      `code reviews: ${walks.map((r) => `v${r.version}`).join(", ")} (latest has ${plural(latest, "comment")})`,
    );
  }
  say(`signing: ${describeSigning(await signing(session.root, "config"))}`);
  const applied = session.applied();
  say(
    applied === null
      ? "applied: never"
      : `applied: plan v${applied.version} as ${applied.branch} at ${short(applied.head)}`,
  );
  return 0;
}

function skillTargets(args: Args): SkillTargets {
  return {
    harness: args.values.get("harness"),
    all: args.flags.has("all"),
    project: args.flags.has("project"),
    dryRun: args.flags.has("dry-run"),
  };
}

function missingDraft(error: MissingDraftError, cwd: string): string {
  return `no draft at ${relative(cwd, error.path)} yet; your coding agent writes it from \`follow-me prompt\`, or \`follow-me plan --naive\` writes one commit per file`;
}

const PACKAGE_NAME = "@shiyuphan/follow-me";

/**
 * Updates the global package, then refreshes every installed skill copy, which otherwise
 * stays at the old version. FOLLOW_ME_UPGRADE_COMMAND replaces the npm call in tests.
 */
function upgrade(targets: SkillTargets, cwd: string): number {
  const override = process.env["FOLLOW_ME_UPGRADE_COMMAND"];
  const command =
    override === undefined
      ? ["npm", "install", "-g", `${PACKAGE_NAME}@latest`]
      : ["sh", "-c", override];
  const [file, ...args] = command;
  if (file === undefined) return 1;
  say(`${targets.dryRun ? "would run" : "running"}: ${override ?? command.join(" ")}`);
  if (!targets.dryRun) {
    try {
      execFileSync(file, args, { stdio: "inherit" });
    } catch (error) {
      console.error(`follow-me: upgrade failed: ${error instanceof Error ? error.message : error}`);
      return 1;
    }
  }
  const code = runInstall({ ...targets, list: false }, homedir(), cwd, say, refuseLinks);
  if (code === 0) say(`next: follow-me --version`);
  return code;
}

const HELP_OR_VERSION = new Set(["--help", "--version"]);

/**
 * The port the page was last served on for this session. A server that died or exited idle
 * takes its record with it; reusing the port keeps an open page on a live origin.
 */
function rememberedPort(session: Session): number | undefined {
  refuseStateLinks(join(session.dir, "page.json"));
  try {
    const raw: unknown = JSON.parse(readFileSync(join(session.dir, "page.json"), "utf8"));
    if (typeof raw === "object" && raw !== null && "port" in raw) {
      const port = raw.port;
      if (typeof port === "number" && Number.isInteger(port) && port > 0) return port;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function rememberPort(session: Session, port: number): void {
  refuseStateLinks(join(session.dir, "page.json"));
  writeFileSync(join(session.dir, "page.json"), `${JSON.stringify({ port })}\n`);
}

export async function main(argv: readonly string[], cwd: string): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === undefined || (command.startsWith("--") && !HELP_OR_VERSION.has(command))) {
      const spec = {
        values: ["wait", "base", "branch", "port", "syntax", "name"],
        flags: ["no-open", "author", "reviewer", "allow-syntax-errors", "force", "sign", "no-sign"],
      };
      return await entry(cwd, parseArgs(argv, spec));
    }
    switch (command) {
      case "extract": {
        const args = parseArgs(rest, { values: ["base", "branch"] });
        summarize(await extractSession(cwd, sessionOpts(args)), cwd);
        const branch = branchFlag(args);
        next(`follow-me prompt${branch}, or follow-me plan --naive${branch}`);
        return 0;
      }
      case "check":
        return await check(cwd, parseArgs(rest, { values: ["branch", "syntax"] }));
      case "apply":
        return await apply(
          cwd,
          parseArgs(rest, {
            values: ["name", "syntax"],
            flags: ["force", "sign", "no-sign", "allow-syntax-errors"],
          }),
        );
      case "status":
        parseArgs(rest, {});
        return await status(cwd);
      case "prompt": {
        const args = parseArgs(rest, { values: ["branch"], flags: ["walk"] });
        const session = await openSession(cwd, sessionOpts(args));
        process.stdout.write(renderPrompt(promptInput(session, modeOf(args), args)));
        return 0;
      }
      case "plan":
        return await plan(cwd, parseArgs(rest, { values: ["branch"], flags: ["walk", "naive"] }));
      case "split": {
        const spec = {
          values: ["base", "branch", "syntax"],
          flags: ["no-open", "allow-syntax-errors"],
        };
        return await split(cwd, parseArgs(rest, spec));
      }
      case "review": {
        const spec = {
          values: ["base", "branch", "port", "timeout"],
          flags: ["no-open", "detach", "wait"],
        };
        return await review(cwd, parseArgs(rest, spec));
      }
      case "walk": {
        const spec = { values: ["base", "branch", "port"], flags: ["no-open", "detach"] };
        return await walk(cwd, parseArgs(rest, spec));
      }
      case "server":
        return await serverCommand(rest);
      case "feedback":
        return await feedback(
          cwd,
          parseArgs(rest, { values: ["branch"], flags: ["walk", "json", "markdown"] }),
        );
      case "watch": {
        const spec = { values: ["since", "timeout", "branch"], flags: ["json", "follow"] };
        return await watch(cwd, parseArgs(rest, spec));
      }
      case "wait": {
        const spec = { values: ["timeout", "branch"], flags: ["off"] };
        return await wait(cwd, parseArgs(rest, spec));
      }
      case "checks": {
        const spec = {
          values: ["dir", "version", "syntax", "name"],
          flags: ["allow-syntax-errors", "force", "sign", "no-sign"],
        };
        return await checks(parseArgs(rest, spec));
      }
      case "hook":
        parseArgs(rest, {});
        return await hook();
      case "suggest":
        return await suggest(cwd, parseArgs(rest, { values: ["branch", "as", "fail"] }));
      case "reply": {
        const spec = { values: ["body", "diagram", "map", "branch"], flags: ["interim"] };
        return await reply(cwd, parseArgs(rest, spec));
      }
      case "explain": {
        const spec = { values: ["commit", "unit", "lines", "body", "diagram", "branch"] };
        return await explain(cwd, parseArgs(rest, spec));
      }
      case "show":
        return await showRef(cwd, parseArgs(rest, { values: ["branch"] }));
      case "coverage":
        return await coverage(
          cwd,
          parseArgs(rest, { values: ["test", "at", "branch"], flags: ["reset"] }),
        );
      case "report":
        return await report(
          cwd,
          parseArgs(rest, { values: ["branch"], flags: ["json", "markdown"] }),
        );
      case "clean": {
        const args = parseArgs(rest, { flags: ["all", "dry-run"] });
        const opts = { all: args.flags.has("all"), dryRun: args.flags.has("dry-run") };
        for (const path of await cleanSessions(cwd, opts)) say(relative(cwd, path));
        return 0;
      }
      case "install": {
        const args = parseArgs(rest, {
          values: ["harness"],
          flags: ["all", "project", "dry-run", "list"],
        });
        return runInstall(
          { ...skillTargets(args), list: args.flags.has("list") },
          homedir(),
          cwd,
          say,
          refuseLinks,
        );
      }
      case "uninstall": {
        const args = parseArgs(rest, { values: ["harness"], flags: ["all", "project", "dry-run"] });
        return runUninstall(skillTargets(args), homedir(), cwd, say, refuseLinks);
      }
      case "upgrade": {
        const args = parseArgs(rest, { values: ["harness"], flags: ["all", "project", "dry-run"] });
        return upgrade(skillTargets(args), cwd);
      }
      case "help":
      case "-h":
      case "--help":
        say(parseArgs(rest, { flags: ["all"] }).flags.has("all") ? USAGE : SHORT_USAGE);
        return 0;
      case "-v":
      case "--version":
        say(`follow-me ${packageVersion()}`);
        return 0;
      default:
        throw new UsageError(`unknown command "${command}"\n${SHORT_USAGE}`);
    }
  } catch (error) {
    if (error instanceof HelpRequested) {
      const asked = command === undefined || command === "help" ? null : usageOf(command);
      say(asked ?? SHORT_USAGE);
      return 0;
    }
    const known = [
      UsageError,
      CoverageError,
      LcovError,
      BranchMovedError,
      BranchRefusedError,
      SessionFileError,
      SessionLockedError,
      LinkedPathError,
      RegistrationError,
      GitError,
      NotARepositoryError,
    ];
    if (error instanceof MissingDraftError) {
      console.error(`follow-me: ${missingDraft(error, cwd)}`);
    } else if (error instanceof DiffParseError) {
      console.error(`follow-me: could not parse the diff, please report this: ${error.message}`);
    } else if (error instanceof Error && known.some((k) => error instanceof k)) {
      console.error(`follow-me: ${error.message}`);
    } else console.error(error);
    return 1;
  }
}
