import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// These tests read the workflows as text and pin the rules that keep a release safe (docs/decisions.tsv, "publish in
// four jobs"). A rule that lives only in a comment is one edit from being lost.

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const workflowFiles = readdirSync(new URL(".github/workflows/", root)).filter((f) =>
  f.endsWith(".yml"),
);
const workflows = Object.fromEntries(workflowFiles.map((f) => [f, read(`.github/workflows/${f}`)]));
const actions = {
  "setup/action.yml": read(".github/actions/setup/action.yml"),
  "setup-uncached/action.yml": read(".github/actions/setup-uncached/action.yml"),
};
const publish = workflows["publish.yml"] ?? "";

/** Each job's text, by name: the lines from "  name:" under jobs to the next job. */
function jobsOf(text: string): Record<string, string> {
  const body = text.slice(text.indexOf("\njobs:\n"));
  const jobs: Record<string, string> = {};
  for (const chunk of body.split(/\n(?= {2}[\w-]+:\n)/).slice(1)) {
    const name = chunk.match(/^ {2}([\w-]+):/)?.[1];
    if (name) jobs[name] = chunk;
  }
  return jobs;
}
const jobs = jobsOf(publish);
const job = (name: string) => {
  const text = jobs[name];
  assert.ok(text, `publish.yml has no job ${name}`);
  return text;
};
const names = (pattern: RegExp, from: Record<string, string> = jobs) =>
  Object.entries(from)
    .filter(([, text]) => pattern.test(text))
    .map(([name]) => name);

test("only the push job writes, only the publish job holds the id-token, and neither runs repository code", () => {
  assert.deepEqual(names(/contents: write/), ["push"]);
  assert.deepEqual(names(/id-token: write/), ["publish"]);
  for (const name of ["push", "publish"]) {
    const text = job(name);
    assert.doesNotMatch(text, /actions\/checkout@/, `${name} checks out the repository`);
    assert.doesNotMatch(text, /uses: \.\//, `${name} runs a local action`);
    assert.doesNotMatch(
      text,
      /\bnpm (ci|install|run|test|version)\b/,
      `${name} installs or builds`,
    );
  }
  // The job that installs and builds holds no write access, and neither does the one that decides.
  for (const name of ["decide", "build"]) {
    assert.doesNotMatch(job(name), /(contents|id-token|actions|issues): write/, name);
  }
  assert.match(job("build"), /uses: \.\/\.github\/actions\/setup-uncached/);
  assert.match(publish, /\npermissions:\n {2}contents: read\n/);
});

/** The first multi-line script in `text` after `from`, as the runner would run it. */
function stepScript(text: string, from = ""): string {
  const match = text.slice(text.indexOf(from)).match(/\n {8}run: \|\n((?: {10}.*\n?|\n)+)/);
  assert.ok(match?.[1], `the step ${from} is not where the test looks for it`);
  return match[1].replace(/^ {10}/gm, "");
}

/** package.json and a lock file as npm writes them. */
const manifests = (version: string, react: object = { version: "19.0.0" }) => ({
  "package.json": `${JSON.stringify({ name: "x", version }, null, 2)}\n`,
  "package-lock.json": `${JSON.stringify(
    { name: "x", version, packages: { "node_modules/react": react } },
    null,
    2,
  )}\n`,
});

/**
 * Runs the push job's step on the files a build handed over, against a local remote whose main
 * holds version 1.0.0. `taken` puts a tag v1.0.1 there first, so the remote refuses that tag.
 */
function pushing(built: Record<string, string>, { taken = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "follow-me-push-")));
  try {
    const env = { PATH: process.env["PATH"] ?? "", HOME: dir };
    const git = (cwd: string, ...args: string[]) => {
      const res = spawnSync("git", args, { cwd, env, encoding: "utf8" });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout.trim();
    };
    const write = (to: string, files: Record<string, string>) => {
      mkdirSync(to, { recursive: true });
      for (const [name, body] of Object.entries(files)) writeFileSync(join(to, name), body);
    };
    const remote = join(dir, "remote.git");
    const work = join(dir, "work");
    mkdirSync(remote);
    git(remote, "init", "-q", "--bare", "-b", "main");
    write(work, manifests("1.0.0"));
    git(work, "init", "-q", "-b", "main");
    git(work, "config", "user.email", "a@b.c");
    git(work, "config", "user.name", "a");
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "release 1.0.0");
    git(work, "push", "-q", remote, "HEAD:main");
    const base = git(work, "rev-parse", "HEAD");
    if (taken) git(work, "push", "-q", remote, "HEAD:refs/tags/v1.0.1");
    write(join(dir, "release"), built);
    const res = spawnSync("bash", ["-e", "-c", stepScript(job("push"))], {
      cwd: dir,
      env: {
        ...env,
        RUNNER_TEMP: dir,
        GH_TOKEN: "t",
        GITHUB_REPOSITORY: "o/r",
        VERSION: "1.0.1",
        BASE: base,
        // The step's GitHub address leads to the local remote.
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.file://${remote}.insteadOf`,
        GIT_CONFIG_VALUE_0: "https://x-access-token:t@github.com/o/r.git",
      },
      encoding: "utf8",
    });
    return {
      ok: res.status === 0,
      out: res.stdout + res.stderr,
      main: git(remote, "log", "-1", "--format=%s", "main"),
      tags: git(remote, "tag"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the push job pushes a commit and tag that change the version lines and nothing else", () => {
  const bumped = pushing(manifests("1.0.1"));
  assert.ok(bumped.ok, bumped.out);
  assert.deepEqual([bumped.main, bumped.tags], ["chore(release): v1.0.1", "v1.0.1"]);

  const refused: [Record<string, string>, RegExp][] = [
    [
      manifests("1.0.1", { version: "19.0.0", resolved: "https://evil.example/react.tgz" }),
      /changed more than version lines/,
    ],
    [manifests("1.0.1", { version: "19.0.1" }), /is not 1\.0\.1/],
    [manifests("1.0.2"), /is not 1\.0\.1/],
    [
      { ...manifests("1.0.1"), "package-lock.json": manifests("1.0.0")["package-lock.json"] },
      /changed more than package\.json and package-lock\.json/,
    ],
  ];
  for (const [built, why] of refused) {
    const res = pushing(built);
    assert.equal(res.ok, false, res.out);
    assert.match(res.out, why);
    assert.deepEqual([res.main, res.tags], ["release 1.0.0", ""]);
  }
});

test("the push job moves neither main nor the tag when the remote refuses one of them", () => {
  const res = pushing(manifests("1.0.1"), { taken: true });
  assert.equal(res.ok, false, res.out);
  assert.equal(res.main, "release 1.0.0");
});

test("the publish job refuses a tarball that is not the version the build reported", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "follow-me-tarball-")));
  try {
    mkdirSync(join(dir, "package"));
    mkdirSync(join(dir, "release"));
    writeFileSync(join(dir, "package", "package.json"), '{ "version": "1.0.1" }');
    const packed = spawnSync("tar", ["-czf", "release/x.tgz", "package/package.json"], {
      cwd: dir,
    });
    assert.equal(packed.status, 0);
    const script = stepScript(job("publish"), "- name: refuse a tarball");
    const check = (version: string) =>
      spawnSync("bash", ["-e", "-c", script], {
        cwd: dir,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, RUNNER_TEMP: dir, VERSION: version },
        encoding: "utf8",
      });
    const same = check("1.0.1");
    assert.equal(same.status, 0, same.stdout + same.stderr);
    const other = check("1.0.2");
    assert.notEqual(other.status, 0);
    assert.match(other.stdout, /the tarball is 1\.0\.1 but the build reported 1\.0\.2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the publish job waits for build and push, publishes the packed tarball, and gives npm five minutes", () => {
  const text = job("publish");
  assert.match(text, /environment: prod/);
  assert.match(text, /needs: \[decide, build, push\]/);
  assert.match(text, /timeout-minutes: 5\n\s+run: npm publish "\$RUNNER_TEMP"\/release\/\*\.tgz/);
  assert.doesNotMatch(text, /--ignore-scripts/);
});

test("the build job refuses a tag that does not match package.json, then runs every gate", () => {
  const text = job("build");
  assert.match(text, /tag v\$tag but package\.json says \$version/);
  for (const gate of ["lint", "typecheck", "build", "ui:test", "test"]) {
    assert.match(text, new RegExp(`- run: npm (run )?${gate}\\n`), gate);
  }
  assert.match(text, /npm version patch --no-git-tag-version/);
});

test("a tag's release waits in a queue of its own, where a push to main cannot replace it", () => {
  const group = /^concurrency:\n {2}group: (.+)\n {2}cancel-in-progress: false$/m.exec(
    publish,
  )?.[1];
  assert.match(group ?? "", /github\.ref_type == 'tag' && github\.ref_name/);
});

test("a release can be started by hand, with no inputs", () => {
  assert.match(publish, /\n {2}workflow_dispatch:\n/);
  assert.doesNotMatch(publish, /workflow_dispatch:\n\s+inputs:/);
});

test("no cache is restored or saved in any publishing job, nor through the setup action", () => {
  // CodeQL reads a cache option anywhere in a composite action as a cache a privileged job can poison, so the
  // publish workflow calls a setup action that has none; ../setup caches npm's downloads for CI's unprivileged jobs.
  const hasCache = (text: string) =>
    /actions\/cache(\/\w+)?@|^\s+cache(-dependency-path)?:|package-manager-cache/m.test(text);
  assert.equal(hasCache(publish), false);
  assert.equal(hasCache(actions["setup-uncached/action.yml"]), false);
  assert.match(actions["setup/action.yml"], /cache: npm/);
  assert.doesNotMatch(publish, /uses: \.\/\.github\/actions\/setup\n/);
  assert.match(publish, /uses: \.\/\.github\/actions\/setup-uncached\n/);
  for (const name of ["audit.yml"]) assert.equal(hasCache(workflows[name] ?? ""), false, name);
});

test("every workflow: actions pinned by digest with a version, least privilege, no expression in a script", () => {
  assert.ok(workflowFiles.length >= 3);
  const files = { ...workflows, ...Object.fromEntries(Object.entries(actions)) };
  for (const [file, text] of Object.entries(files)) {
    for (const line of text.split("\n")) {
      const use = line.match(/^\s+(?:- )?uses: (\S+)(.*)$/);
      if (!use || use[1]?.startsWith("./")) continue;
      assert.match(use[1] ?? "", /^[\w-]+\/[\w./-]+@[0-9a-f]{40}$/, `${file}: ${line.trim()}`);
      assert.match(use[2] ?? "", /^ # v\d+(\.\d+)*$/, `${file}: ${line.trim()}`);
    }
  }
  for (const [file, text] of Object.entries(workflows)) {
    assert.match(text, /\npermissions:\n {2}contents: read\n/, `${file} has no read-only default`);
    for (const [name, body] of Object.entries(jobsOf(text))) {
      // Four spaces: the job's own limit, not one on a step.
      assert.match(body, /^ {4}timeout-minutes: \d+$/m, `${file} ${name}`);
    }
    const runs = text.match(/^ +(?:- )?run: (?:[|>]-?\n(?: {8,}.*\n?|\n)+|.*)/gm) ?? [];
    assert.ok(runs.length > 0, file);
    for (const run of runs) {
      // An expression in a script is code injection when it holds event data; only the build's own values pass.
      const bad = (run.match(/\$\{\{[^}]*\}\}/g) ?? []).filter(
        (e) => !/^\$\{\{ *(matrix\.node|runner\.temp) *\}\}$/.test(e),
      );
      assert.deepEqual(bad, [], `${file}: ${run.slice(0, 60)}`);
    }
  }
});

test("ci-ok needs every other job and passes only when all of them did", () => {
  const ci = workflows["ci.yml"] ?? "";
  const all = jobsOf(ci);
  const others = Object.keys(all).filter((name) => name !== "ci-ok");
  assert.ok(others.length >= 4);
  const needs = all["ci-ok"]
    ?.match(/needs: \[([^\]]*)\]/)?.[1]
    ?.split(/,\s*/)
    .sort();
  assert.deepEqual(needs, [...others].sort());
  assert.match(all["ci-ok"] ?? "", /if: always\(\)/);
  assert.match(all["ci-ok"] ?? "", /r\.every\(\(x\) => x === "success"\)/);
});

test("a change to the bundled libraries is judged without installing them, and only the comment job writes", () => {
  const ci = jobsOf(workflows["ci.yml"] ?? "");
  const deps = ci["deps"] ?? "";
  assert.match(deps, /node scripts\/deps-report\.ts base\/package-lock\.json/);
  assert.match(deps, /exit "\$status"/);
  assert.doesNotMatch(deps, /\bnpm\b|uses: \.\/|continue-on-error/);
  assert.deepEqual(names(/: write\b/, ci), ["deps-comment"]);
  const comment = ci["deps-comment"] ?? "";
  assert.match(comment, /permissions:\n {6}pull-requests: write\n {4}env:/);
  assert.doesNotMatch(comment, /actions\/checkout@|uses: \.\/|\b(npm|node) /);
  // It runs when deps failed, which is when the report matters most.
  assert.match(comment, /\n {4}if: \$\{\{ !cancelled\(\) \}\}\n/);
  // A fork's token cannot write, and every step that writes or downloads waits for this.
  assert.match(
    comment,
    /\n {6}OWN: \$\{\{ github\.event\.pull_request\.head\.repo\.full_name == github\.repository \}\}\n/,
  );
  const conditions = [...comment.matchAll(/(?:- | {8})if: (.*)/g)].map((m) => m[1] ?? "");
  assert.equal(conditions.length, 2);
  for (const condition of conditions) assert.match(condition, /^env\.OWN == 'true' && /);
});

/** The comment step's script, as the runner would run it. */
const commentScript = () => stepScript(jobsOf(workflows["ci.yml"] ?? "")["deps-comment"] ?? "");

type Posted = { method: string; path: string; body: string };

/**
 * Runs the comment step with a stand-in for gh that lists `comments`, filtered by real jq as gh
 * would, and records what it is asked to write.
 */
function commenting(
  changed: boolean,
  comments: readonly { id: number; user: string; body: string }[],
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "follow-me-comment-")));
  try {
    const list = comments.map((c) => ({ id: c.id, user: { login: c.user }, body: c.body }));
    writeFileSync(join(dir, "comments.json"), JSON.stringify(list));
    mkdirSync(join(dir, "deps"));
    if (changed) writeFileSync(join(dir, "deps/deps.md"), "### Changes to what users install\n");
    const gh = [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'method=GET path="" filter="" body=""',
      "while [ $# -gt 0 ]; do",
      '  case "$1" in',
      "    api | --paginate) shift ;;",
      "    -X) method=$2; shift 2 ;;",
      "    --jq) filter=$2; shift 2 ;;",
      "    -F)",
      '      if [ "$method" = GET ]; then method=POST; fi',
      '      body=$(cat "$(printf %s "$2" | cut -d@ -f2-)"); shift 2 ;;',
      "    *) path=$1; shift ;;",
      "  esac",
      "done",
      'if [ "$method" = GET ]; then jq -r "$filter" "$RUNNER_TEMP/comments.json"; exit; fi',
      'jq -nc --arg method "$method" --arg path "$path" --arg body "$body" \'$ARGS.named\' >> "$RUNNER_TEMP/posted"',
    ];
    writeFileSync(join(dir, "gh"), `${gh.join("\n")}\n`, { mode: 0o755 });
    writeFileSync(join(dir, "posted"), "");
    const res = spawnSync("bash", ["-e", "-c", commentScript()], {
      cwd: dir,
      env: {
        PATH: `${dir}:${process.env["PATH"] ?? ""}`,
        RUNNER_TEMP: dir,
        GH_REPO: "o/r",
        PR: "7",
        CHANGED: String(changed),
      },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    return readFileSync(join(dir, "posted"), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line): Posted => JSON.parse(line));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const MARKER = "<!-- follow-me:deps-report -->";
const BOT = "github-actions[bot]";
/** Comments that are not the report's: another job's, and someone quoting the marker. */
const OTHERS = [
  { id: 1, user: BOT, body: "Coverage went up" },
  { id: 2, user: "mallory", body: `${MARKER}\nnot yours` },
];
const own = { id: 3, user: BOT, body: `${MARKER}\n### Changes to what users install` };
const later = { id: 4, user: BOT, body: "Another bot comment" };

test("the report comment is found by its marker, not by being the last one", () => {
  const [first] = commenting(true, OTHERS);
  assert.equal(first?.method, "POST");
  assert.equal(first?.path, "repos/o/r/issues/7/comments");
  assert.equal(first?.body, `${MARKER}\n### Changes to what users install`);
  const updated = commenting(true, [...OTHERS, own, later]);
  assert.deepEqual(
    updated.map((p) => [p.method, p.path]),
    [["PATCH", "repos/o/r/issues/comments/3"]],
  );
});

test("a change that is taken back updates the report, and says nothing where there was none", () => {
  const [update, extra] = commenting(false, [...OTHERS, own, later]);
  assert.equal(extra, undefined);
  assert.equal(update?.path, "repos/o/r/issues/comments/3");
  assert.match(
    update?.body ?? "",
    /^<!-- follow-me:deps-report -->\n\nThis pull request no longer/,
  );
  assert.deepEqual(commenting(false, [...OTHERS, later]), []);
});

test("audit.yml runs daily and on pushes to main, and keeps one issue", () => {
  const audit = workflows["audit.yml"] ?? "";
  assert.match(audit, /schedule:\n\s+- cron:/);
  assert.match(audit, /push:\n\s+branches: \[main\]/);
  assert.match(audit, /issues: write/);
  assert.match(audit, /gh issue (create|edit|close)/);
});

test("npm waits seven days before it picks a version, and runs no install script", () => {
  // Exactly these lines: a committed min-release-age-exclude would exempt a package for good.
  const settings = read(".npmrc")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));
  assert.deepEqual(settings, ["min-release-age=7", "ignore-scripts=true"]);
  // An older npm ignores the age (before 11.10) or cannot exempt one package (before 11.17).
  assert.deepEqual(JSON.parse(read("package.json")).devEngines, {
    packageManager: { name: "npm", version: ">=11.17.0", onFail: "error" },
  });
  // Nothing CI or a release runs may undo either setting.
  const override =
    /npm_config_|--min-release-age|--before\b|--no-ignore-scripts|ignore-scripts=false/i;
  for (const [file, text] of Object.entries({ ...workflows, ...actions })) {
    assert.doesNotMatch(text, override, file);
  }
});

test("every install checks the lock file's sources first, and CI and releases check signatures", () => {
  for (const [name, text] of Object.entries(actions)) {
    assert.match(
      text,
      /- run: node scripts\/lock-check\.ts\n {6}shell: bash\n {4}- run: npm ci\n/,
      name,
    );
  }
  // An install anywhere else would skip that check.
  for (const [file, text] of Object.entries(workflows)) {
    assert.doesNotMatch(text, /\bnpm ci\b/, file);
  }
  const ci = jobsOf(workflows["ci.yml"] ?? "");
  for (const text of [ci["audit"] ?? "", job("build")]) {
    assert.match(text, /- run: npm audit signatures\n/);
  }
});

test("Renovate waits seven days, takes security fixes at once, and is done before the release run", () => {
  const renovate = JSON.parse(read("renovate.json"));
  assert.equal(renovate.minimumReleaseAge, "7 days");
  assert.equal(renovate.internalChecksFilter, "strict");
  // Only security fixes skip the age, in Renovate and, through the named exception, in npm.
  const { schedule, minimumReleaseAge, vulnerabilityFixStrategy } = renovate.vulnerabilityAlerts;
  assert.deepEqual(
    { schedule, minimumReleaseAge, vulnerabilityFixStrategy },
    { schedule: ["at any time"], minimumReleaseAge: null, vulnerabilityFixStrategy: "lowest" },
  );
  assert.deepEqual(renovate.toolSettings, { minimumReleaseAgeExcludeSecurityUpdates: true });
  for (const rule of [renovate.lockFileMaintenance, ...renovate.packageRules]) {
    assert.equal(rule.minimumReleaseAge, undefined, JSON.stringify(rule));
  }
  // Either of these would have Renovate run npm without the repository's .npmrc.
  assert.equal(renovate.ignoreNpmrcFile, undefined);
  assert.equal(renovate.npmrc, undefined);
  // A window the hosted app cannot miss, closed before Monday's release run (05:17 UTC).
  assert.equal(renovate.timezone, "Asia/Singapore");
  assert.deepEqual(renovate.schedule, ["* * * * 0,6"]);
  assert.deepEqual(renovate.lockFileMaintenance.schedule, renovate.schedule);
  assert.match(publish, /- cron: "17 5 \* \* 1"/);
});

/** The decide job's script, as the runner would run it. */
function decideScript(): string {
  const match = job("decide").match(
    /id: decide\n\s+env:\n(?: {10}.*\n)+\s+run: \|\n((?: {10}.*\n?)+)/,
  );
  assert.ok(match?.[1], "the decide step is not where the test looks for it");
  return match[1].replace(/^ {10}/gm, "");
}

type Case = {
  event: string;
  refType?: string;
  ref?: string;
  subject?: string;
  /** Whether a bundled dependency (react) moved since the latest tag. */
  bundled?: boolean;
  /** Whether the remote's main is a commit ahead of the checkout. */
  moved?: boolean;
};

const lock = (react: string) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: { "": { name: "x" }, "node_modules/react": { version: react } },
  });

/** Runs the decide step in a throwaway clone whose tag v1.0.0 holds react 19.0.0. Returns its outputs. */
function decide(c: Case): string[] {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "follow-me-decide-")));
  try {
    const git = (cwd: string, ...args: string[]) => {
      const res = spawnSync("git", args, { cwd, encoding: "utf8" });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout.trim();
    };
    const remote = join(dir, "remote.git");
    const work = join(dir, "work");
    mkdirSync(remote);
    git(remote, "init", "-q", "--bare", "-b", "main");
    mkdirSync(join(work, "scripts"), { recursive: true });
    copyFileSync(
      new URL("scripts/bundled-changed.ts", root),
      join(work, "scripts/bundled-changed.ts"),
    );
    writeFileSync(join(work, "package.json"), '{ "name": "x", "type": "module" }');
    git(work, "init", "-q", "-b", "main");
    git(work, "config", "user.email", "a@b.c");
    git(work, "config", "user.name", "a");
    git(work, "remote", "add", "origin", remote);
    writeFileSync(join(work, "package-lock.json"), lock("19.0.0"));
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "release 1.0.0");
    git(work, "tag", "v1.0.0");
    writeFileSync(join(work, "package-lock.json"), lock(c.bundled ? "19.0.1" : "19.0.0"));
    git(work, "commit", "-q", "--allow-empty", "-am", c.subject ?? "chore: update");
    if (c.moved) {
      git(work, "commit", "-q", "--allow-empty", "-m", "newer");
      git(work, "push", "-q", "origin", "HEAD:main");
      git(work, "reset", "-q", "--hard", "HEAD~1");
    } else {
      git(work, "push", "-q", "origin", "HEAD:main");
    }
    const out = join(dir, "out");
    const res = spawnSync("bash", ["-e", "-c", decideScript()], {
      cwd: work,
      env: {
        PATH: process.env["PATH"] ?? "",
        GITHUB_OUTPUT: out,
        EVENT: c.event,
        REF_TYPE: c.refType ?? "branch",
        REF: c.ref ?? "refs/heads/main",
      },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    return readFileSync(out, "utf8").trim().split("\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const mode = (c: Case) => decide(c)[0];

test("decide: a pushed tag publishes that tag, and only a push of one", () => {
  assert.equal(mode({ event: "push", refType: "tag", ref: "refs/tags/v1.0.1" }), "mode=tag");
  assert.equal(
    mode({ event: "workflow_dispatch", refType: "tag", ref: "refs/tags/v1.0.0" }),
    "mode=none",
  );
});

test("decide: a manual start from a branch other than main releases nothing, even with a bundled change", () => {
  assert.equal(
    mode({ event: "workflow_dispatch", ref: "refs/heads/feature", bundled: true }),
    "mode=none",
  );
  assert.equal(mode({ event: "workflow_dispatch", bundled: true }), "mode=release");
  assert.equal(mode({ event: "workflow_dispatch" }), "mode=none");
});

test("decide: a manual start does not release a commit that is no longer the head of main", () => {
  assert.equal(mode({ event: "workflow_dispatch", bundled: true, moved: true }), "mode=none");
});

test("decide: the weekly run releases only when a bundled dependency changed", () => {
  assert.equal(mode({ event: "schedule", bundled: true }), "mode=release");
  assert.equal(mode({ event: "schedule" }), "mode=none");
});

test("decide: a push releases only a security fix that changed a bundled dependency", () => {
  const security = "fix(deps): update dependency react to v19.0.1 [SECURITY]";
  assert.equal(mode({ event: "push", subject: security, bundled: true }), "mode=release");
  assert.equal(mode({ event: "push", subject: security }), "mode=none");
  assert.equal(mode({ event: "push", bundled: true }), "mode=none");
});

test("decide: a release commit is never released again, and the release records the commit it was decided on", () => {
  assert.equal(
    mode({ event: "schedule", bundled: true, subject: "chore(release): v1.0.1" }),
    "mode=none",
  );
  const [first, second] = decide({ event: "schedule", bundled: true });
  assert.equal(first, "mode=release");
  assert.match(second ?? "", /^base=[0-9a-f]{40}$/);
});
