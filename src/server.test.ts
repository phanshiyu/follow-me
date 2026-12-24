import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import { parseComment } from "./comments.ts";
import type { Host, Loader, Registration, ReviewState } from "./server.ts";
import {
  ago,
  loadDraftComments,
  PortInUseError,
  parseRegistration,
  RegistrationError,
  sessionIdOf,
  startServer,
} from "./server.ts";
import type { CarriedComment, PreviousVersion, Review } from "./types.ts";

const HUNK_A = "h_aaaaaaaaaaaa";
const HUNK_B = "h_bbbbbbbbbbbb";
const FILE_C = "f_cccccccccccc";

// JSON.parse is the only brand-free way to build branded literals without a cast.
function twoCommitState(comments: readonly unknown[] = []): ReviewState {
  return JSON.parse(
    JSON.stringify({
      mode: "split",
      anchor: {
        schema: "follow-me/session@1",
        branch: "feature",
        baseRef: "main",
        base: "1".repeat(40),
        tip: "2".repeat(40),
        tipTree: "3".repeat(40),
      },
      version: 3,
      planHash: "hash-of-v3",
      commits: [
        {
          index: 0,
          message: "add parser",
          refs: [
            { unit: HUNK_A, select: { kind: "lines", changes: [0, 1] } },
            { unit: HUNK_B, select: { kind: "lines", changes: [0] } },
          ],
          changes: [],
        },
        {
          index: 1,
          message: "use parser",
          refs: [
            { unit: HUNK_A, select: { kind: "lines", changes: [2, 3] } },
            { unit: FILE_C, select: { kind: "lines", changes: [] } },
          ],
          changes: [],
        },
      ],
      units: [
        {
          kind: "hunk",
          id: HUNK_A,
          path: "src/a.ts",
          oldStart: 0,
          changeCount: 4,
          body: [
            { op: "-", text: "old1\n", change: 0 },
            { op: "+", text: "new1\n", change: 1 },
            { op: " ", text: "same\n" },
            { op: "-", text: "old2\n", change: 2 },
            { op: "+", text: "new2\n", change: 3 },
          ],
        },
        {
          kind: "hunk",
          id: HUNK_B,
          path: "src/b.ts",
          oldStart: 4,
          changeCount: 1,
          body: [{ op: "+", text: "added\n", change: 0 }],
        },
        {
          kind: "file",
          id: FILE_C,
          path: "logo.png",
          before: null,
          after: { mode: "100644", blob: "4".repeat(40) },
          reason: "binary",
        },
      ],
      comments,
    }),
  );
}

type Running = {
  readonly url: string;
  readonly dir: string;
  readonly done: Promise<Review | null>;
  readonly host: Host;
};

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "follow-me-server-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function registration(dir: string, version = 3): Registration {
  const parsed = parseRegistration({
    dir,
    mode: "split",
    version,
    hash: "hash-of-v3",
    lockToken: null,
  });
  assert.ok(parsed, "a well-formed registration parses");
  return parsed;
}

/** A loader over fixed states keyed by session dir; the real one reads .follow-me/ from disk. */
function fixedLoader(states: ReadonlyMap<string, ReviewState>, released: string[] = []): Loader {
  return async (r) => {
    const state = states.get(r.dir);
    if (!state) throw new RegistrationError(`${r.dir} is not a session`);
    return {
      repo: `/repos${r.dir}`,
      reviewsDir: join(r.dir, "reviews"),
      state,
      release: () => released.push(r.dir),
      previous: null,
      carried: [],
      earlier: null,
    };
  };
}

async function serve(t: TestContext, load: Loader, idleMs = 60_000): Promise<Host> {
  const host = await startServer({ port: 0, idleMs, load });
  t.after(() => host.close());
  return host;
}

async function start(t: TestContext, state: ReviewState): Promise<Running> {
  const dir = await tempDir(t);
  const host = await serve(t, fixedLoader(new Map([[dir, state]])));
  const { summary, done } = await host.register(registration(dir));
  return { url: new URL(summary.url, host.url).href, dir: join(dir, "reviews"), done, host };
}

const hunkAnchor = { kind: "hunk", unit: HUNK_A, commit: 0, changes: [1] };
const newComment = (body: string) => ({
  anchor: hunkAnchor,
  context: { commitMessage: "add parser", path: "src/a.ts" },
  body,
});

// Response.json() is typed unknown; the tests assert on the shapes they read.
async function jsonOf(res: Response) {
  return JSON.parse(await res.text());
}

async function post(url: string, path: string, body: unknown): Promise<Response> {
  return fetch(new URL(path, url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("a review session autosaves a draft and ends by writing the Review", async (t) => {
  const run = await start(t, twoCommitState());

  const initial = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(initial.version, 3);
  assert.deepEqual(initial.comments, []);
  assert.equal(initial.commits.length, 2);

  const created = await post(run.url, "api/comments", newComment("why drop old1?"));
  assert.equal(created.status, 201);
  const { id } = await jsonOf(created);
  assert.match(id, /^c_[a-z2-7]{6}$/);

  const edited = {
    id,
    ...newComment("why drop old1 here?"),
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const put = await fetch(new URL(`api/comments/${id}`, run.url), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(edited),
  });
  assert.equal(put.status, 200);
  // The words changed, so the server stamped the edit.
  const { editedAt } = await jsonOf(put);
  assert.match(editedAt, /^\d{4}-\d\d-\d\dT/);

  const message = await jsonOf(
    await post(run.url, "api/comments", {
      anchor: { kind: "message", commit: 1 },
      context: { commitMessage: "use parser", path: null },
      body: "too vague",
    }),
  );
  const gone = await fetch(new URL(`api/comments/${message.id}`, run.url), { method: "DELETE" });
  assert.equal(gone.status, 200);

  const draft = JSON.parse(await readFile(join(run.dir, "v3.draft.json"), "utf8"));
  assert.deepEqual(draft, {
    schema: "follow-me/review-draft@1",
    planVersion: 3,
    comments: [{ ...edited, editedAt }],
  });

  const ended = await post(run.url, "api/end", {});
  assert.equal(ended.status, 200);
  const review = await run.done;

  const onDisk = JSON.parse(await readFile(join(run.dir, "v3.json"), "utf8"));
  assert.match(onDisk.endedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(onDisk, {
    schema: "follow-me/review@1",
    mode: "split",
    planVersion: 3,
    planHash: "hash-of-v3",
    endedAt: review?.endedAt,
    comments: [{ ...edited, editedAt }],
  });
  await assert.rejects(stat(join(run.dir, "v3.draft.json")), { code: "ENOENT" });
  assert.equal((await fetch(new URL("api/state", run.url))).status, 404);
  assert.deepEqual(run.host.sessions(), []);
});

test("a malformed comment gets 400 and leaves the draft unchanged", async (t) => {
  const run = await start(t, twoCommitState());
  const { id } = await jsonOf(await post(run.url, "api/comments", newComment("keep me")));
  const draftFile = join(run.dir, "v3.draft.json");
  const before = await readFile(draftFile, "utf8");

  const goodPut = { id, ...newComment("x"), createdAt: "2026-01-01T00:00:00.000Z" };
  const attempts: [string, string, unknown][] = [
    ["POST", "api/comments", { ...newComment("x"), anchor: { kind: "hunk", unit: "nope" } }],
    ["POST", "api/comments", { ...newComment("x"), body: 7 }],
    ["POST", "api/comments", { ...newComment("x"), anchor: { ...hunkAnchor, commit: 9 } }],
    [
      "POST",
      "api/comments",
      { ...newComment("x"), anchor: { ...hunkAnchor, unit: "h_ffffffffffff" } },
    ],
    ["PUT", `api/comments/${id}`, { ...goodPut, anchor: { kind: "plan", extra: 1 }, body: null }],
    ["PUT", `api/comments/${id}`, { ...goodPut, id: "c_zzzzzz" }],
    ["PUT", "api/comments/c_abcdef", { ...goodPut, id: "bad id" }],
    ["PUT", `api/comments/${id}`, "not an object"],
  ];
  for (const [method, path, body] of attempts) {
    const res = await fetch(new URL(path, run.url), {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 400, `${method} ${path} ${JSON.stringify(body)}`);
  }
  const garbage = await fetch(new URL("api/comments", run.url), { method: "POST", body: "{nope" });
  assert.equal(garbage.status, 400);

  assert.equal(await readFile(draftFile, "utf8"), before);
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(state.comments.length, 1);
  assert.equal(state.comments[0].body, "keep me");

  await post(run.url, "api/end", {});
  await run.done;
});

test("a draft from an unfinished session comes back through loadDraftComments", async (t) => {
  const first = await start(t, twoCommitState());
  const { id } = await jsonOf(await post(first.url, "api/comments", newComment("pending")));
  const restored = await loadDraftComments(first.dir, twoCommitState().version);
  assert.equal(restored.length, 1);
  assert.equal(restored[0]?.id, id);
  assert.equal(restored[0]?.body, "pending");

  const state = await jsonOf(await fetch(new URL("api/state", first.url)));
  assert.equal(state.comments[0].id, id);
  await post(first.url, "api/end", {});
  await first.done;
});

test("a session registered with saved comments replays them, replies included, oldest first", async (t) => {
  const saved = (id: string, at: string, replies: unknown[] = []) => ({
    ...newComment(id),
    id,
    createdAt: at,
    ...(replies.length === 0 ? {} : { replies }),
  });
  const reply = {
    id: "r_aaaaaa",
    author: "reviewer",
    body: "and this",
    createdAt: "2026-10-21T12:02:00Z",
  };
  const run = await start(
    t,
    twoCommitState([
      saved("c_bbbbbb", "2026-10-21T12:03:00Z"),
      saved("c_aaaaaa", "2026-10-21T12:01:00Z", [reply]),
    ]),
  );
  const log = await jsonOf(await fetch(new URL("api/events?since=0&timeout=0", run.url)));
  assert.deepEqual(
    log.events.map(
      (e: { seq: number; type: string; comment?: { id: string }; reply?: { id: string } }) => [
        e.seq,
        e.type,
        e.comment?.id ?? e.reply?.id,
      ],
    ),
    [
      [1, "comment", "c_aaaaaa"],
      [2, "reply", "r_aaaaaa"],
      [3, "comment", "c_bbbbbb"],
    ],
  );
});

test("requests from a foreign origin are refused", async (t) => {
  const run = await start(t, twoCommitState());
  const res = await fetch(new URL("api/comments", run.url), {
    method: "POST",
    headers: { origin: "http://evil.example", "content-type": "application/json" },
    body: JSON.stringify(newComment("x")),
  });
  assert.equal(res.status, 403);
  await post(run.url, "api/end", {});
  await run.done;
});

async function startWithUi(t: TestContext, uiDir: URL): Promise<Running> {
  const dir = await tempDir(t);
  const host = await startServer({
    port: 0,
    idleMs: 60_000,
    load: fixedLoader(new Map([[dir, twoCommitState()]])),
    uiDir,
  });
  t.after(() => host.close());
  const { summary, done } = await host.register(registration(dir));
  return { url: new URL(summary.url, host.url).href, dir: join(dir, "reviews"), done, host };
}

test("the built page is served under /s/<id>/ and /report, its assets at the root", async (t) => {
  const ui = await tempDir(t);
  await mkdir(join(ui, "assets"));
  await writeFile(
    join(ui, "index.html"),
    '<title>follow-me review</title><link rel="stylesheet" crossorigin href="/assets/index-Cd34.css">',
  );
  await writeFile(join(ui, "assets", "index-Ab12.js"), "export {};");
  await writeFile(join(ui, "assets", "geist-latin-wght-normal-Bg.woff2"), "font");
  await writeFile(join(ui, "style.css"), "body {}");
  const run = await startWithUi(t, pathToFileURL(`${ui}/`));

  const page = await fetch(run.url);
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(await page.text(), /<title>follow-me review<\/title>/);
  assert.equal((await fetch(new URL("report", run.url))).status, 200);
  const bare = await fetch(run.url.slice(0, -1), { redirect: "manual" });
  assert.deepEqual([bare.status, bare.headers.get("location")], [308, new URL(run.url).pathname]);

  const script = await fetch(new URL("/assets/index-Ab12.js", run.url));
  assert.deepEqual(
    [script.headers.get("content-type"), script.headers.get("cache-control")],
    ["text/javascript; charset=utf-8", "max-age=31536000, immutable"],
  );
  const font = await fetch(new URL("/assets/geist-latin-wght-normal-Bg.woff2", run.url));
  assert.equal(font.headers.get("content-type"), "font/woff2");
  const css = await fetch(new URL("/style.css", run.url));
  assert.deepEqual([css.status, css.headers.get("cache-control")], [200, "no-store"]);
  for (const bad of ["/nope.js", "/assets/nope.js", "/assets/%2e%2e%2fstyle.css", "/index.html"]) {
    assert.equal((await fetch(new URL(bad, run.url))).status, 404, bad);
  }
  const gone = await fetch(new URL("/s/000000000000/", run.url));
  assert.equal(gone.status, 404);
  const ended = await gone.text();
  assert.match(ended, /<h1>This review has ended<\/h1>/);
  assert.match(ended, /<a class="fm-button" href="\/">All sessions<\/a>/);
  // The server's pages share the built page's stylesheet, so its font and tokens.
  assert.match(ended, /<link rel="stylesheet" href="\/assets\/index-Cd34\.css" \/>/);
  assert.match(
    await (await fetch(new URL("/", run.url))).text(),
    /<link rel="stylesheet" href="\/assets\/index-Cd34\.css" \/>/,
  );
  assert.equal((await fetch(new URL("/s/000000000000/api/state", run.url))).status, 404);
  await post(run.url, "api/end", {});
  await run.done;
});

test("without a build the page says how to make one", async (t) => {
  const run = await startWithUi(t, pathToFileURL(`${await tempDir(t)}/`));
  const page = await fetch(run.url);
  assert.equal(page.status, 503);
  assert.match(await page.text(), /npm run build/);
  // The server's own pages stand on style.css alone when there is no page stylesheet to share.
  assert.doesNotMatch(await (await fetch(new URL("/", run.url))).text(), /\/assets\/.*\.css/);
  assert.equal((await fetch(new URL("/assets/index-Ab12.js", run.url))).status, 404);
  await post(run.url, "api/end", {});
  await run.done;
});

test("one server hosts two sessions, lists them, and saves each review in its own place", async (t) => {
  const [one, two] = [await tempDir(t), await tempDir(t)];
  const released: string[] = [];
  const states = new Map([
    [one, twoCommitState()],
    [two, twoCommitState()],
  ]);
  const host = await serve(t, fixedLoader(states, released));
  const first = await host.register(registration(one));
  const second = await host.register(registration(two));
  assert.deepEqual(
    [first.summary.url, second.summary.url],
    [`/s/${sessionIdOf(one)}/`, `/s/${sessionIdOf(two)}/`],
  );
  const urlOf = (r: { summary: { url: string } }) => new URL(r.summary.url, host.url).href;
  await post(urlOf(first), "api/comments", newComment("from one"));
  await post(urlOf(second), "api/comments", newComment("from two"));
  await post(urlOf(second), "api/comments", newComment("also two"));

  const listed = await jsonOf(await fetch(new URL("/api/sessions", host.url)));
  assert.deepEqual(listed, [
    {
      id: sessionIdOf(one),
      url: `/s/${sessionIdOf(one)}/`,
      repo: `/repos${one}`,
      branch: "feature",
      mode: "split",
      version: 3,
      comments: 1,
      openedAt: first.summary.openedAt,
    },
    {
      id: sessionIdOf(two),
      url: `/s/${sessionIdOf(two)}/`,
      repo: `/repos${two}`,
      branch: "feature",
      mode: "split",
      version: 3,
      comments: 2,
      openedAt: second.summary.openedAt,
    },
  ]);
  // The first session resolves its thread and an agent listens to it, so it was active last.
  const firstId = (await jsonOf(await fetch(new URL("api/state", urlOf(first))))).comments[0].id;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await post(urlOf(first), "api/resolved", { comment: firstId, resolved: true });
  const listening = eventsOf(urlOf(first), 2, 400);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const index = await (await fetch(host.url)).text();
  await listening;
  const rows = [...index.matchAll(/<a class="fm-row" href="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(rows, [`/s/${sessionIdOf(one)}/`, `/s/${sessionIdOf(two)}/`]);
  assert.ok(
    index.includes(
      `<span class="fm-repo">${basename(two)}</span> <span class="fm-branch">feature</span> <span class="fm-chip">plan v3</span>`,
    ),
  );
  assert.ok(
    index.includes('<span class="fm-meta">2 open threads · 2 comments · opened just now</span>'),
  );
  assert.match(index, /0 open threads · 1 comment · opened just now<span class="fm-agent">/);
  assert.match(index, /<span class="fm-when">active just now<\/span>/);

  await Promise.all([post(urlOf(first), "api/end", {}), post(urlOf(second), "api/end", {})]);
  const [a, b] = await Promise.all([first.done, second.done]);
  assert.deepEqual(
    [a?.comments.map((c) => c.body), b?.comments.map((c) => c.body)],
    [["from one"], ["from two", "also two"]],
  );
  const onDisk = JSON.parse(await readFile(join(two, "reviews", "v3.json"), "utf8"));
  assert.deepEqual(
    onDisk.comments.map((c: { body: string }) => c.body),
    ["from two", "also two"],
  );
  assert.deepEqual(released.sort(), [one, two].sort());
  assert.deepEqual(await jsonOf(await fetch(new URL("/api/sessions", host.url))), []);
  assert.match(await (await fetch(host.url)).text(), /<h1>No sessions yet<\/h1>/);
});

test("session ages read as a person would say them", () => {
  assert.deepEqual(
    [ago(30_000), ago(5 * 60_000), ago(3 * 3_600_000), ago(26 * 3_600_000), ago(80 * 3_600_000)],
    ["just now", "5 min ago", "3 h ago", "1 day ago", "3 days ago"],
  );
});

test("registering a session again returns the same URL, and a different plan is refused", async (t) => {
  const dir = await tempDir(t);
  const host = await serve(t, fixedLoader(new Map([[dir, twoCommitState()]])));
  const body = registration(dir);
  const first = await post(host.url, "/api/sessions", body);
  const again = await post(host.url, "/api/sessions", body);
  assert.deepEqual([first.status, again.status], [201, 200]);
  assert.equal((await jsonOf(again)).url, `/s/${sessionIdOf(dir)}/`);
  const other = await post(host.url, "/api/sessions", registration(dir, 4));
  assert.deepEqual(
    [other.status, await jsonOf(other)],
    [409, { error: "this session is already open as a review of plan v3; end it first" }],
  );
  const unknown = await post(host.url, "/api/sessions", registration("/elsewhere"));
  assert.deepEqual(
    [unknown.status, await jsonOf(unknown)],
    [409, { error: "/elsewhere is not a session" }],
  );
  const malformed = await post(host.url, "/api/sessions", { ...body, dir: "relative" });
  assert.equal(malformed.status, 400);
  assert.equal(host.sessions().length, 1);
});

test("the server answers health with its marker and stops once idle with no session", async (t) => {
  const dir = await tempDir(t);
  const host = await serve(t, fixedLoader(new Map([[dir, twoCommitState()]])), 50);
  const health = await jsonOf(await fetch(new URL("/api/health", host.url)));
  assert.deepEqual(health, { app: "follow-me", pid: process.pid });

  const { summary, done } = await host.register(registration(dir));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(host.sessions().length, 1, "a hosted session keeps the server up");
  await post(new URL(summary.url, host.url).href, "api/end", {});
  assert.equal((await done)?.planVersion, 3);
  await host.closed;
  await assert.rejects(fetch(new URL("/api/health", host.url)));
});

test("closing the server abandons open sessions without writing a review", async (t) => {
  const run = await start(t, twoCommitState());
  await post(run.url, "api/comments", newComment("kept in the draft"));
  await run.host.close();
  assert.equal(await run.done, null);
  await assert.rejects(stat(join(run.dir, "v3.json")), { code: "ENOENT" });
  assert.equal(
    (await loadDraftComments(run.dir, twoCommitState().version))[0]?.body,
    "kept in the draft",
  );
});

test("a taken port is reported as PortInUseError", async (t) => {
  const first = await serve(t, fixedLoader(new Map()));
  await assert.rejects(
    startServer({ port: first.port, idleMs: 0, load: fixedLoader(new Map()) }),
    (error: unknown) => error instanceof PortInUseError && error.port === first.port,
  );
});

const CONCERN = "k_0a1b2c3d";

/** The two-commit state with one agent concern on the first commit's first hunk. */
function stateWithConcern(): ReviewState {
  const state = twoCommitState();
  return JSON.parse(
    JSON.stringify({
      ...state,
      commits: state.commits.map((c, i) =>
        i === 0
          ? {
              ...c,
              concerns: [
                {
                  id: CONCERN,
                  unit: HUNK_A,
                  severity: "major",
                  kind: "bug",
                  text: "old1 is dropped without its guard.",
                  lines: [1],
                },
              ],
            }
          : c,
      ),
    }),
  );
}

/** A loader whose state follows the registered version, as the real one's does. */
function versionedLoader(released: string[], refuse = 0, base = twoCommitState): Loader {
  return async (r, held) => {
    if (r.version === refuse) throw new RegistrationError(`plan v${r.version} no longer fits`);
    // JSON.parse is the only brand-free way to build branded literals without a cast.
    const asked = {
      id: "c_abcdef",
      kind: "question",
      anchor: hunkAnchor,
      context: { commitMessage: "add parser", path: "src/a.ts" },
      body: "why drop old1?",
      createdAt: "2026-10-21T12:00:00.000Z",
    };
    const later = r.version > 3;
    const previous: PreviousVersion | null = later
      ? JSON.parse(
          JSON.stringify({
            version: 3,
            comments: [asked],
            responses: [{ comment: "c_abcdef", status: "answered", note: "see v4" }],
          }),
        )
      : null;
    const carried: CarriedComment[] = later
      ? JSON.parse(
          JSON.stringify([
            {
              comment: asked,
              unit: HUNK_A,
              offsets: null,
              changed: true,
              path: "src/a.ts",
              newLine: 12,
            },
          ]),
        )
      : [];
    return {
      repo: "/repo",
      reviewsDir: join(r.dir, "reviews"),
      state: { ...base(), version: r.version, planHash: r.hash },
      release: held ?? (() => released.push(r.dir)),
      previous,
      carried,
      earlier: null,
    };
  };
}

async function startVersioned(t: TestContext, refuse = 0, base = twoCommitState) {
  const dir = await tempDir(t);
  const released: string[] = [];
  const host = await serve(t, versionedLoader(released, refuse, base));
  const { summary, done } = await host.register(registration(dir));
  const url = new URL(summary.url, host.url).href;
  return { url, dir, reviews: join(dir, "reviews"), host, done, released };
}

async function eventsOf(url: string, since: number, timeout: number) {
  return jsonOf(await fetch(new URL(`api/events?since=${since}&timeout=${timeout}`, url)));
}

test("events: a poll returns at once when news exists, wakes on news and times out empty", async (t) => {
  const run = await start(t, stateWithConcern());
  assert.deepEqual(await eventsOf(run.url, 0, 50), { seq: 0, events: [] });

  const waiting = eventsOf(run.url, 0, 20_000);
  const { id } = await jsonOf(await post(run.url, "api/comments", newComment("why drop old1?")));
  const woken = await waiting;
  assert.equal(woken.seq, 1);
  assert.deepEqual(
    woken.events.map((e: { seq: number; type: string }) => [e.seq, e.type]),
    [[1, "comment"]],
  );
  assert.equal(woken.events[0].comment.id, id);

  // News after `since` is returned without waiting, so a long timeout costs nothing.
  const edited = {
    id,
    ...newComment("why drop old1 here?"),
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  await fetch(new URL(`api/comments/${id}`, run.url), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(edited),
  });
  await post(run.url, `api/comments/${id}/replies`, { author: "agent", body: "see the guard" });
  await post(run.url, `api/concerns/${CONCERN}`, {
    decision: "kept",
    severity: "blocker",
    note: "yes",
  });
  await fetch(new URL(`api/comments/${id}`, run.url), { method: "DELETE" });
  const all = await eventsOf(run.url, 0, 60_000);
  assert.deepEqual(
    all.events.map((e: { seq: number; type: string }) => [e.seq, e.type]),
    [
      [1, "comment"],
      [2, "comment-updated"],
      [3, "reply"],
      [4, "concern"],
      [5, "comment-deleted"],
    ],
  );
  assert.equal(all.seq, 5);
  assert.equal(all.events[2].commentId, id);
  assert.equal(all.events[2].reply.author, "agent");
  assert.match(all.events[3].decidedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(
    { ...all.events[3], seq: 0, decidedAt: undefined },
    {
      seq: 0,
      decidedAt: undefined,
      type: "concern",
      concernId: CONCERN,
      decision: "kept",
      severity: "blocker",
      note: "yes",
    },
  );
  assert.deepEqual(all.events[4], { seq: 5, type: "comment-deleted", id });
  assert.deepEqual(
    (await eventsOf(run.url, 3, 60_000)).events.map((e: { seq: number }) => e.seq),
    [4, 5],
  );

  const ending = eventsOf(run.url, 5, 20_000);
  await post(run.url, "api/end", {});
  const last = await ending;
  assert.deepEqual(last.events, [{ seq: 6, type: "ended", review: join(run.dir, "v3.json") }]);
});

test("events: a bad cursor or timeout is refused", async (t) => {
  const run = await start(t, twoCommitState());
  for (const query of ["since=-1", "since=x", "timeout=-5", "timeout="]) {
    const res = await fetch(new URL(`api/events?${query}`, run.url));
    assert.equal(res.status, 400, query);
  }
  const ahead = await fetch(new URL("api/events?since=9&timeout=10", run.url));
  assert.equal(ahead.status, 409);
});

test("a reply lives on its comment, survives the page's edits and lands in the saved review", async (t) => {
  const run = await start(t, twoCommitState());
  const { id } = await jsonOf(await post(run.url, "api/comments", newComment("why drop old1?")));

  const diagram = "flowchart LR\n  a --> b";
  const res = await post(run.url, `api/comments/${id}/replies`, {
    author: "agent",
    body: "It is replaced one line later.",
    diagram,
  });
  assert.equal(res.status, 201);
  const reply = await jsonOf(res);
  assert.match(reply.id, /^r_[a-z2-7]{6}$/);
  await post(run.url, `api/comments/${id}/replies`, { author: "reviewer", body: "ok, thanks" });

  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.deepEqual(
    state.comments[0].replies.map((r: { author: string; body: string }) => [r.author, r.body]),
    [
      ["agent", "It is replaced one line later."],
      ["reviewer", "ok, thanks"],
    ],
  );
  assert.equal(state.comments[0].replies[0].diagram, diagram);

  // The page's copy of the comment has no replies; saving it must not erase the conversation.
  const stale = { id, ...newComment("why drop old1 here?"), createdAt: "2026-01-01T00:00:00.000Z" };
  const put = await fetch(new URL(`api/comments/${id}`, run.url), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(stale),
  });
  assert.equal((await jsonOf(put)).replies.length, 2);

  const draft = JSON.parse(await readFile(join(run.dir, "v3.draft.json"), "utf8"));
  assert.equal(draft.comments[0].replies[0].id, reply.id);

  await post(run.url, "api/end", {});
  await run.done;
  const saved = JSON.parse(await readFile(join(run.dir, "v3.json"), "utf8"));
  assert.equal(saved.comments[0].body, "why drop old1 here?");
  assert.deepEqual(
    saved.comments[0].replies.map((r: { author: string }) => r.author),
    ["agent", "reviewer"],
  );
});

test("a malformed reply gets 400 and an unknown comment 404", async (t) => {
  const run = await start(t, twoCommitState());
  const { id } = await jsonOf(await post(run.url, "api/comments", newComment("q")));
  const attempts: unknown[] = [
    { author: "robot", body: "x" },
    { author: "agent", body: "  " },
    { author: "agent", body: 3 },
    { author: "agent", body: "x", diagram: "just words" },
    "text",
  ];
  for (const body of attempts) {
    assert.equal((await post(run.url, `api/comments/${id}/replies`, body)).status, 400);
  }
  const missing = await post(run.url, "api/comments/c_zzzzzz/replies", {
    author: "agent",
    body: "x",
  });
  assert.equal(missing.status, 404);
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(state.comments[0].replies, undefined);
});

test("concern decisions and questions reach the saved review, the report and its markdown file", async (t) => {
  const run = await start(t, stateWithConcern());
  const initial = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(initial.commits[0].concerns[0].id, CONCERN);
  assert.deepEqual(initial.concerns, []);
  assert.equal(initial.previous, null);
  assert.equal(initial.seq, 0);

  for (const body of [{ decision: "maybe" }, { decision: "kept", severity: "huge" }, "kept"]) {
    assert.equal((await post(run.url, `api/concerns/${CONCERN}`, body)).status, 400);
  }
  assert.equal((await post(run.url, "api/concerns/k_ffffffff", { decision: "kept" })).status, 404);
  const decided = await post(run.url, `api/concerns/${CONCERN}`, {
    decision: "kept",
    severity: "blocker",
    note: "Agreed.",
  });
  assert.equal(decided.status, 200);
  await post(run.url, "api/comments", {
    ...newComment("why drop old1?"),
    kind: "question",
    context: { commitMessage: "add parser", path: "src/a.ts", lines: ["-old1", "+new1"] },
  });

  const md = await fetch(new URL("api/report", run.url));
  assert.equal(md.status, 200);
  assert.match(md.headers.get("content-type") ?? "", /^text\/markdown/);
  const live = await md.text();
  assert.ok(
    live.includes("### line 1 · blocker · bug · raised by the agent, kept by the reviewer"),
  );
  assert.ok(live.includes("Agent: old1 is dropped without its guard.\nReviewer: Agreed."));
  assert.ok(live.includes("Reviewer asked: why drop old1?"));

  const draft = JSON.parse(await readFile(join(run.dir, "v3.draft.json"), "utf8"));
  const [stamped] = draft.concerns;
  assert.match(stamped.decidedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(draft.concerns, [
    {
      concern: CONCERN,
      decision: "kept",
      severity: "blocker",
      note: "Agreed.",
      decidedAt: stamped.decidedAt,
    },
  ]);

  // The server owns the time: a client cannot back-date a decision, and a second one restamps.
  await post(run.url, `api/concerns/${CONCERN}`, {
    decision: "dismissed",
    decidedAt: "2000-01-01T00:00:00.000Z",
  });
  const second = JSON.parse(await readFile(join(run.dir, "v3.draft.json"), "utf8"));
  assert.notEqual(second.concerns[0].decidedAt, "2000-01-01T00:00:00.000Z");
  assert.ok(second.concerns[0].decidedAt >= stamped.decidedAt);
  await post(run.url, `api/concerns/${CONCERN}`, {
    decision: "kept",
    severity: "blocker",
    note: "Agreed.",
  });

  await post(run.url, "api/end", {});
  await run.done;
  const saved = JSON.parse(await readFile(join(run.dir, "v3.json"), "utf8"));
  assert.equal(saved.concerns[0].decision, "kept");
  assert.match(saved.concerns[0].decidedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(saved.comments[0].kind, "question");
  assert.deepEqual(saved.comments[0].context.lines, ["-old1", "+new1"]);
  const file = await readFile(join(run.dir, "v3.md"), "utf8");
  assert.ok(file.startsWith("# Review of plan v3\n"));
  assert.ok(file.includes("## Code issues (1 issue: 1 blocker)"));
});

test("a version swap keeps the URL, finalizes the old draft and starts a fresh comment set", async (t) => {
  const run = await startVersioned(t);
  const { id } = await jsonOf(await post(run.url, "api/comments", newComment("why drop old1?")));
  await post(run.url, `api/comments/${id}/replies`, { author: "agent", body: "on it" });

  const swapped = await post(run.url, "api/version", { version: 4, hash: "hash-of-v4" });
  assert.equal(swapped.status, 200);
  const summary = await jsonOf(swapped);
  assert.equal(new URL(summary.url, run.host.url).href, run.url);
  assert.equal(summary.version, 4);
  assert.equal(run.host.sessions().length, 1);
  assert.deepEqual(run.released, [], "the lock moves with the session, it is not released");

  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(state.version, 4);
  assert.equal(state.planHash, "hash-of-v4");
  assert.deepEqual(state.comments, []);
  assert.equal(state.previous.version, 3);
  assert.equal(state.previous.responses[0].status, "answered");
  assert.equal(state.seq, 3);

  const old = JSON.parse(await readFile(join(run.reviews, "v3.json"), "utf8"));
  assert.equal(old.mode, "split");
  assert.equal(old.planVersion, 3);
  assert.equal(old.comments[0].id, id);
  assert.equal(old.comments[0].replies[0].body, "on it");
  assert.ok((await readFile(join(run.reviews, "v3.md"), "utf8")).startsWith("# Review of plan v3"));
  await assert.rejects(stat(join(run.reviews, "v3.draft.json")), { code: "ENOENT" });

  // What v3 said comes first, then the loader's earlier review the session does not hold.
  const events = await eventsOf(run.url, 2, 10);
  assert.deepEqual(
    events.events.map(
      (e: { type: string; version: number; carried: { comment: { id: string } }[] }) => [
        e.type,
        e.version,
        e.carried.map((c) => c.comment.id),
      ],
    ),
    [["version", 4, [id, "c_abcdef"]]],
  );

  // New comments belong to v4, and a swap with nothing said writes no review.
  const next = await jsonOf(await post(run.url, "api/comments", newComment("and now?")));
  assert.ok((await readFile(join(run.reviews, "v4.draft.json"), "utf8")).includes(next.id));
  await post(run.url, "api/end", {});
  await run.done;
  assert.deepEqual(run.released, [run.dir]);
  assert.equal(JSON.parse(await readFile(join(run.reviews, "v4.json"), "utf8")).planVersion, 4);
});

test("after a swap the carried threads come with the state and the event, and take replies", async (t) => {
  const run = await startVersioned(t);
  await post(run.url, "api/version", { version: 4, hash: "hash-of-v4" });
  const [swap] = (await eventsOf(run.url, 0, 10)).events;
  const carriedShape = {
    unit: HUNK_A,
    offsets: null,
    changed: true,
    path: "src/a.ts",
    newLine: 12,
  };
  assert.deepEqual(
    { ...swap.carried[0], comment: swap.carried[0].comment.id },
    {
      ...carriedShape,
      comment: "c_abcdef",
    },
  );

  const res = await post(run.url, "api/comments/c_abcdef/replies", {
    author: "agent",
    body: "Changed the guard in src/a.ts:12.",
  });
  assert.equal(res.status, 201);
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.deepEqual(
    state.previous.comments[0].replies.map((r: { body: string }) => r.body),
    ["Changed the guard in src/a.ts:12."],
  );
  assert.deepEqual(
    state.carried[0].comment.replies.map((r: { body: string }) => r.body),
    ["Changed the guard in src/a.ts:12."],
  );
  const [, reply] = (await eventsOf(run.url, 0, 10)).events;
  assert.deepEqual([reply.type, reply.commentId], ["reply", "c_abcdef"]);
  const draft = JSON.parse(await readFile(join(run.reviews, "v4.draft.json"), "utf8"));
  assert.deepEqual(
    draft.earlierReplies.map((e: { comment: string; replies: unknown[] }) => [
      e.comment,
      e.replies.length,
    ]),
    [["c_abcdef", 1]],
  );
  assert.equal(
    (await post(run.url, "api/comments/c_zzzzzz/replies", { author: "agent", body: "x" })).status,
    404,
  );
});

test("a swap with nothing said writes no review, and bad swaps change nothing", async (t) => {
  const run = await startVersioned(t, 9);
  assert.equal((await post(run.url, "api/version", { version: 4, hash: "h4" })).status, 200);
  await assert.rejects(stat(join(run.reviews, "v3.json")), { code: "ENOENT" });
  await assert.rejects(stat(join(run.reviews, "v3.draft.json")), { code: "ENOENT" });

  const noop = await post(run.url, "api/version", { version: 4, hash: "h4" });
  assert.equal(noop.status, 200);
  assert.equal((await eventsOf(run.url, 0, 10)).seq, 1, "no second version event");
  const attempts: [unknown, number][] = [
    [{ version: 4, hash: "other" }, 409],
    [{ version: 3, hash: "old" }, 409],
    [{ version: 9, hash: "gone" }, 409],
    [{ version: 0, hash: "x" }, 400],
    [{ version: 5 }, 400],
    ["v5", 400],
  ];
  for (const [body, status] of attempts) {
    assert.equal((await post(run.url, "api/version", body)).status, status, JSON.stringify(body));
  }
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(state.version, 4);
});

/** Reads data frames from an event stream until `count` arrived or the stream closed. */
async function frames(res: Response, count: number) {
  const reader = res.body?.getReader();
  assert.ok(reader, "the stream has a body");
  const decoder = new TextDecoder();
  let text = "";
  let closed = false;
  while (text.split("\n\n").filter((f) => f.includes("data: ")).length < count) {
    const { done, value } = await reader.read();
    if (done) {
      closed = true;
      break;
    }
    text += decoder.decode(value, { stream: true });
  }
  if (!closed) {
    // Whether the server closes the stream is part of what callers assert.
    const next = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 300)),
    ]);
    closed = next?.done === true;
  }
  const events = text
    .split("\n\n")
    .flatMap((f) => (f.includes("data: ") ? [f] : []))
    .map((f) => ({
      id: /^id: (\d+)$/m.exec(f)?.[1],
      data: JSON.parse(/^data: (.*)$/m.exec(f)?.[1] ?? "null"),
    }));
  return { events, closed, text };
}

test("the event stream replays, pushes new events and closes after the end", async (t) => {
  const run = await start(t, twoCommitState());
  await post(run.url, "api/comments", newComment("first"));

  const res = await fetch(new URL("api/events/stream?since=0", run.url));
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
  const pushed = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await post(run.url, "api/comments", newComment("second"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await post(run.url, "api/end", {});
  })();
  const seen = await frames(res, 3);
  await pushed;
  assert.deepEqual(
    seen.events.map((e) => [e.id, e.data.type]),
    [
      ["1", "comment"],
      ["2", "comment"],
      ["3", "ended"],
    ],
  );
  assert.equal(seen.events[0]?.data.comment.body, "first");
  assert.equal(seen.events[1]?.data.comment.body, "second");
  assert.ok(seen.closed, "the stream closes after the ended event");
});

test("a reconnecting stream resumes after Last-Event-ID, and a cursor ahead is refused", async (t) => {
  const run = await start(t, twoCommitState());
  await post(run.url, "api/comments", newComment("first"));
  await post(run.url, "api/comments", newComment("second"));
  const res = await fetch(new URL("api/events/stream", run.url), {
    headers: { "last-event-id": "1" },
  });
  const seen = await frames(res, 1);
  assert.deepEqual(
    seen.events.map((e) => e.id),
    ["2"],
  );
  assert.equal((await fetch(new URL("api/events/stream?since=9", run.url))).status, 409);
  assert.equal((await fetch(new URL("api/events/stream?since=x", run.url))).status, 400);
});

const rowsAnchor = (offsets: readonly number[], changes: readonly number[]) => ({
  kind: "hunk",
  unit: HUNK_A,
  commit: 0,
  changes,
  offsets,
});

test("row offsets, context rows included, survive POST, PUT, state, autosave and the review file", async (t) => {
  const run = await start(t, twoCommitState());
  const mixed = {
    ...newComment("why is same untouched?"),
    anchor: rowsAnchor([1, 2], [1]),
    context: { commitMessage: "add parser", path: "src/a.ts", lines: ["+new1", " same"] },
  };
  const contextOnly = { ...mixed, anchor: rowsAnchor([2], []), body: "what is same for?" };
  const a = await jsonOf(await post(run.url, "api/comments", mixed));
  const b = await jsonOf(await post(run.url, "api/comments", contextOnly));

  const put = await fetch(new URL(`api/comments/${a.id}`, run.url), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...mixed, id: a.id, createdAt: "2026-01-01T00:00:00.000Z" }),
  });
  assert.equal(put.status, 200);

  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.deepEqual(state.comments[0].anchor.offsets, [1, 2]);
  assert.deepEqual(state.comments[1].anchor, rowsAnchor([2], []));
  assert.deepEqual(state.comments[1].context.lines, ["+new1", " same"]);
  const draft = JSON.parse(await readFile(join(run.dir, "v3.draft.json"), "utf8"));
  assert.deepEqual(draft.comments[0].anchor.offsets, [1, 2]);
  assert.deepEqual(draft.comments[1].anchor, rowsAnchor([2], []));

  await post(run.url, "api/end", {});
  await run.done;
  const saved = JSON.parse(await readFile(join(run.dir, "v3.json"), "utf8"));
  assert.deepEqual(saved.comments[0].anchor, rowsAnchor([1, 2], [1]));
  assert.deepEqual(saved.comments[1].anchor, rowsAnchor([2], []));
  assert.equal(saved.comments[1].id, b.id);
});

test("an agent-authored comment is accepted, shown in state and events, and a reviewer cannot fake one", async (t) => {
  const run = await start(t, twoCommitState());
  const posted = await post(run.url, "api/comments", {
    ...newComment("Here is why."),
    author: "agent",
    diagram: "flowchart LR\n  a --> b",
  });
  assert.equal(posted.status, 201);
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(state.comments[0].author, "agent");
  assert.equal(state.comments[0].diagram, "flowchart LR\n  a --> b");
  const events = await jsonOf(await fetch(new URL("api/events?since=0&timeout=0", run.url)));
  assert.equal(events.events[0].comment.author, "agent");

  const reviewer = await post(run.url, "api/comments", newComment("A question."));
  assert.equal(
    (await jsonOf(await fetch(new URL("api/state", run.url)))).comments[1].author,
    undefined,
  );
  assert.equal(reviewer.status, 201);
  for (const extra of [
    { author: "reviewer" },
    { author: "agent", diagram: "not mermaid" },
    { diagram: "flowchart LR\n  a --> b" },
  ]) {
    const res = await post(run.url, "api/comments", { ...newComment("x"), ...extra });
    assert.equal(res.status, 400, JSON.stringify(extra));
  }
});

test("offsets outside the hunk body, unsorted or on a file unit are refused and change nothing", async (t) => {
  const run = await start(t, twoCommitState());
  await post(run.url, "api/comments", newComment("kept"));
  const before = await readFile(join(run.dir, "v3.draft.json"), "utf8");
  const bad = [
    rowsAnchor([5], []),
    rowsAnchor([0, 99], [0]),
    rowsAnchor([2, 1], []),
    rowsAnchor([1, 1], []),
    rowsAnchor([-1], []),
    rowsAnchor([], []),
    { ...rowsAnchor([0], []), unit: FILE_C },
    { ...rowsAnchor([0], []), changes: null },
  ];
  for (const anchor of bad) {
    const res = await post(run.url, "api/comments", { ...newComment("x"), anchor });
    assert.equal(res.status, 400, JSON.stringify(anchor));
  }
  assert.equal(await readFile(join(run.dir, "v3.draft.json"), "utf8"), before);
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(state.comments.length, 1);
});

test("a flag reaches the agent at once, and submit only says the review is done", async (t) => {
  const run = await start(t, twoCommitState());
  const agentEvents = async (since: number) =>
    jsonOf(await fetch(new URL(`api/events?since=${since}&timeout=0&audience=agent`, run.url)));

  // An older page still sends pending: true; the server ignores it.
  const flag = await jsonOf(
    await post(run.url, "api/comments", {
      ...newComment("guard this"),
      severity: "major",
      pending: true,
    }),
  );
  const seen = await agentEvents(0);
  assert.deepEqual(
    seen.events.map((e: { type: string; comment: { id: string } }) => [e.type, e.comment.id]),
    [["comment", flag.id]],
  );
  assert.equal("pending" in seen.events[0].comment, false);
  const draft = JSON.parse(await readFile(join(run.dir, "v3.draft.json"), "utf8"));
  assert.equal("pending" in draft.comments[0], false);
  assert.match(await (await fetch(new URL("api/report", run.url))).text(), /guard this/);

  assert.deepEqual(await jsonOf(await post(run.url, "api/submit", {})), { released: 0 });
  const after = await agentEvents(1);
  assert.deepEqual(
    after.events.map((e: { type: string }) => e.type),
    ["submitted"],
  );
  await post(run.url, "api/end", {});
  const review = await run.done;
  assert.deepEqual(
    review?.comments.map((c) => c.body),
    ["guard this"],
  );
});

test("exclusions persist in the draft and the review, and the JSON report marks them", async (t) => {
  const run = await start(t, stateWithConcern());
  const { id } = await jsonOf(
    await post(run.url, "api/comments", { ...newComment("guard"), severity: "major" }),
  );
  const asked = await jsonOf(
    await post(run.url, "api/comments", { ...newComment("why?"), kind: "question" }),
  );
  const none = await post(run.url, "api/excluded", { comment: id });
  assert.equal(none.status, 400);
  const missing = await post(run.url, "api/excluded", { comment: "c_zzzzzz", excluded: true });
  assert.equal(missing.status, 404);

  const set = await jsonOf(
    await post(run.url, "api/excluded", { comment: asked.id, excluded: true }),
  );
  assert.deepEqual(set, { comments: [asked.id], concerns: [] });
  await post(run.url, "api/excluded", { concern: CONCERN, excluded: true });
  assert.deepEqual((await jsonOf(await fetch(new URL("api/state", run.url)))).excluded, {
    comments: [asked.id],
    concerns: [CONCERN],
  });
  const draft = JSON.parse(await readFile(join(run.dir, "v3.draft.json"), "utf8"));
  assert.deepEqual(draft.excluded, { comments: [asked.id], concerns: [CONCERN] });

  const items = await jsonOf(await fetch(new URL("api/report?format=json", run.url)));
  assert.deepEqual(
    items.map((i: { kind: string; excluded: boolean }) => [i.kind, i.excluded]),
    [
      ["flag", false],
      ["question", true],
    ],
  );
  assert.equal(items[0].path, "src/a.ts");

  await post(run.url, "api/excluded", { comment: asked.id, excluded: false });
  await post(run.url, "api/end", {});
  const review = await run.done;
  assert.deepEqual(review?.excluded, { comments: [], concerns: [CONCERN] });
});

test("api/coverage serves the agent's run from disk, 404 before it, and its event reaches the page", async (t) => {
  const dir = await tempDir(t);
  const host = await serve(t, fixedLoader(new Map([[dir, twoCommitState()]])));
  const { summary } = await host.register(registration(dir));
  const url = new URL(summary.url, host.url).href;
  const none = await fetch(new URL("api/coverage", url));
  assert.equal(none.status, 404);
  assert.deepEqual(await jsonOf(none), {
    error: "no coverage yet; the agent records it with follow-me coverage",
  });
  assert.equal((await post(url, "api/coverage", {})).status, 404);

  const atTip = {
    tip: "2".repeat(40),
    takenAt: "2026-10-22T14:05:00.000Z",
    files: { "src/a.ts": { lines: { 1: 3, 2: 0 }, branches: { 1: [1, 2] } } },
    tests: {
      "parses old1": { at: { path: "src/a.ts", start: 1, end: 2 }, lines: { "src/a.ts": [1] } },
    },
  };
  await writeFile(join(dir, "coverage.json"), JSON.stringify(atTip));
  const announced = await post(url, "api/coverage", {});
  assert.equal(announced.status, 200);
  assert.deepEqual(await eventsOf(url, 0, 50), {
    seq: 1,
    events: [{ seq: 1, type: "coverage", tip: atTip.tip, takenAt: atTip.takenAt }],
  });
  assert.deepEqual(await jsonOf(await fetch(new URL("api/coverage", url))), {
    ...atTip,
    stale: [],
  });
  // state stays small: coverage is only served on its own route.
  assert.equal("coverage" in (await jsonOf(await fetch(new URL("api/state", url)))), false);

  // A run from a commit this repo does not have describes none of the tip.
  await writeFile(join(dir, "coverage.json"), JSON.stringify({ ...atTip, tip: "9".repeat(40) }));
  assert.deepEqual((await jsonOf(await fetch(new URL("api/coverage", url)))).stale, ["src/a.ts"]);

  await host.close();
  await writeFile(join(dir, "coverage.json"), JSON.stringify(atTip));
  const restarted = await serve(t, fixedLoader(new Map([[dir, twoCommitState()]])));
  const again = await restarted.register(registration(dir));
  const served = await fetch(new URL("api/coverage", new URL(again.summary.url, restarted.url)));
  assert.deepEqual(await jsonOf(served), { ...atTip, stale: [] });
});

const UNIT_OFFER = "o_0a1b2c3d";
const COMMIT_OFFER = "o_4e5f6a7b";

/** The two-commit state with a state-machine offer above HUNK_A and a sequence under commit 2. */
function stateWithOffers(): ReviewState {
  const state = twoCommitState();
  const offers = [
    [
      {
        id: UNIT_OFFER,
        kind: "state-machine",
        label: "Draw the parser as a state machine",
        unit: HUNK_A,
      },
    ],
    [{ id: COMMIT_OFFER, kind: "sequence", label: "Draw how use reaches the parser" }],
  ];
  return JSON.parse(
    JSON.stringify({
      ...state,
      commits: state.commits.map((c, i) => ({ ...c, offers: offers[i] })),
    }),
  );
}

const accepting = (offer: string) => ({
  kind: "question",
  offer,
  body: "Draw the parser as a state machine",
  anchor: { kind: "hunk", unit: HUNK_A, commit: 0, changes: null },
  context: { commitMessage: "add parser", path: "src/a.ts" },
});

test("a question accepts an offer once, and a dismissed offer stays dismissed in the review", async (t) => {
  const run = await start(t, stateWithOffers());
  const accepted = await post(run.url, "api/comments", accepting(UNIT_OFFER));
  assert.equal(accepted.status, 201);
  const { id } = await jsonOf(accepted);
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(state.comments[0].offer, UNIT_OFFER);
  assert.equal(state.comments[0].draw, true, "accepting an offer asks for a drawing");
  assert.deepEqual(state.dismissedOffers, []);

  const refusals = [
    [accepting(UNIT_OFFER), `offer ${UNIT_OFFER} is already accepted by ${id}`],
    [accepting("o_ffffffff"), "offer o_ffffffff is not in plan v3"],
    [
      { ...accepting(COMMIT_OFFER), kind: undefined },
      "malformed comment: offer is only for a reviewer's question",
    ],
    [
      { ...accepting(COMMIT_OFFER), offer: "upload" },
      "malformed comment: offer is not an offer id",
    ],
  ];
  for (const [body, error] of refusals) {
    const res = await post(run.url, "api/comments", body);
    assert.deepEqual([res.status, await jsonOf(res)], [400, { error }]);
  }

  const dismiss = (offer: string) => post(run.url, `api/offers/${offer}/dismiss`, {});
  assert.equal((await dismiss("o_ffffffff")).status, 404);
  const taken = await dismiss(UNIT_OFFER);
  assert.deepEqual(
    [taken.status, await jsonOf(taken)],
    [400, { error: `offer ${UNIT_OFFER} is already accepted by ${id}` }],
  );
  const waved = await dismiss(COMMIT_OFFER);
  assert.deepEqual([waved.status, await jsonOf(waved)], [200, { dismissedOffers: [COMMIT_OFFER] }]);
  assert.equal((await dismiss(COMMIT_OFFER)).status, 200, "dismissing again changes nothing");
  const late = await post(run.url, "api/comments", accepting(COMMIT_OFFER));
  assert.deepEqual(await jsonOf(late), { error: `offer ${COMMIT_OFFER} was dismissed` });

  const events = await eventsOf(run.url, 0, 10);
  assert.deepEqual(
    events.events.map((e: { type: string; offer?: string }) => [e.type, e.offer ?? null]),
    [
      ["comment", null],
      ["offer-dismissed", COMMIT_OFFER],
    ],
  );
  assert.deepEqual((await jsonOf(await fetch(new URL("api/state", run.url)))).dismissedOffers, [
    COMMIT_OFFER,
  ]);
  const draft = JSON.parse(await readFile(join(run.dir, "v3.draft.json"), "utf8"));
  assert.deepEqual(draft.dismissedOffers, [COMMIT_OFFER]);

  // The page's edit of the accepting comment cannot move it to another offer.
  const [saved] = (await jsonOf(await fetch(new URL("api/state", run.url)))).comments;
  const moved = await fetch(new URL(`api/comments/${id}`, run.url), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...saved, offer: COMMIT_OFFER }),
  });
  assert.equal(moved.status, 400);

  await post(run.url, "api/end", {});
  const review = await run.done;
  assert.deepEqual(review?.dismissedOffers, [COMMIT_OFFER]);
  const onDisk = JSON.parse(await readFile(join(run.dir, "v3.json"), "utf8"));
  assert.deepEqual(
    [onDisk.comments[0].offer, onDisk.dismissedOffers],
    [UNIT_OFFER, [COMMIT_OFFER]],
  );
});

test("after a swap an accepted or dismissed offer is never offered again", async (t) => {
  const run = await startVersioned(t, 0, stateWithOffers);
  const { id } = await jsonOf(await post(run.url, "api/comments", accepting(UNIT_OFFER)));
  await post(run.url, `api/offers/${COMMIT_OFFER}/dismiss`, {});
  assert.equal(
    (await post(run.url, "api/version", { version: 4, hash: "hash-of-v4" })).status,
    200,
  );

  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  assert.equal(state.version, 4);
  assert.deepEqual(state.dismissedOffers, [COMMIT_OFFER]);
  const carried = state.carried.find((c: { comment: { id: string } }) => c.comment.id === id);
  assert.equal(carried?.comment.offer, UNIT_OFFER);
  const again = await post(run.url, "api/comments", accepting(UNIT_OFFER));
  assert.deepEqual(
    [again.status, await jsonOf(again)],
    [400, { error: `offer ${UNIT_OFFER} is already accepted by ${id}` }],
  );
  const dismissed = await post(run.url, "api/comments", accepting(COMMIT_OFFER));
  assert.deepEqual(await jsonOf(dismissed), { error: `offer ${COMMIT_OFFER} was dismissed` });
  const draft = JSON.parse(await readFile(join(run.reviews, "v4.draft.json"), "utf8"));
  assert.deepEqual(draft.dismissedOffers, [COMMIT_OFFER]);
});

const drawing = (anchor: object) => ({
  kind: "question",
  draw: true,
  body: "",
  anchor,
  context: { commitMessage: "add parser", path: "src/a.ts" },
});

test("a drawing request is a reviewer's question on a hunk or a commit, asked once while it waits", async (t) => {
  const run = await start(t, twoCommitState());
  const rows = { kind: "hunk", unit: HUNK_A, commit: 0, changes: [0], offsets: [1] };
  const first = await post(run.url, "api/comments", drawing(rows));
  assert.equal(first.status, 201);
  const { id } = await jsonOf(first);
  // A second press on the same rows asks nothing new.
  const twice = await post(run.url, "api/comments", drawing(rows));
  assert.deepEqual([twice.status, await jsonOf(twice)], [201, { id }]);
  const onCommit = await jsonOf(
    await post(run.url, "api/comments", drawing({ kind: "message", commit: 0 })),
  );
  assert.notEqual(onCommit.id, id);
  assert.deepEqual(
    (await eventsOf(run.url, 0, 10)).events.map((e: { type: string }) => e.type),
    ["comment", "comment"],
  );

  const refusals = [
    [{ ...drawing(rows), draw: "yes" }, "malformed comment: draw is not true"],
    [
      { ...drawing(rows), kind: undefined },
      "malformed comment: draw is only for a reviewer's question",
    ],
    [
      { ...drawing(rows), author: "agent" },
      "malformed comment: draw is only for a reviewer's question",
    ],
    [drawing({ kind: "plan" }), "malformed comment: draw is only for a hunk or a commit message"],
  ];
  for (const [body, error] of refusals) {
    const res = await post(run.url, "api/comments", body);
    assert.deepEqual([res.status, await jsonOf(res)], [400, { error }]);
  }

  // The page's edit may give it words, never take the request away or make a question one.
  const [saved] = (await jsonOf(await fetch(new URL("api/state", run.url)))).comments;
  const put = (body: object) =>
    fetch(new URL(`api/comments/${id}`, run.url), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const { draw: _draw, ...plain } = saved;
  assert.equal((await put(plain)).status, 400);
  assert.equal((await put({ ...saved, body: "as a sequence" })).status, 200);

  // Once the agent answers, the same rows can be asked again.
  await post(run.url, `api/comments/${id}/replies`, { author: "agent", body: "Too small." });
  const later = await jsonOf(await post(run.url, "api/comments", drawing(rows)));
  assert.notEqual(later.id, id);
});

test("a review file written before draw existed reads an accepted offer as a drawing request", () => {
  const old = {
    id: "c_abc234",
    anchor: { kind: "message", commit: 1 },
    context: { commitMessage: "use parser", path: null },
    body: "Draw how use reaches the parser",
    createdAt: "2026-10-22T10:00:00Z",
    kind: "question",
    offer: COMMIT_OFFER,
  };
  const parsed = parseComment(old);
  assert.ok(typeof parsed !== "string");
  assert.equal(parsed.draw, true);
});

test("a reply's state map is stored with it and carried across a swap", async (t) => {
  const run = await startVersioned(t);
  const { id } = await jsonOf(await post(run.url, "api/comments", newComment("draw it")));
  const map = {
    states: { Parsing: [{ path: "src/a.ts", start: 1, end: 2 }] },
    transitions: [{ from: "Parsing", to: "Parsing", at: [] }],
  };
  const diagram = "stateDiagram-v2\n  Parsing --> Parsing\n";
  const lonely = await post(run.url, `api/comments/${id}/replies`, {
    author: "agent",
    body: "x",
    map,
  });
  assert.deepEqual(await jsonOf(lonely), {
    error: "malformed reply: map needs the diagram it ties to code",
  });
  const posted = await post(run.url, `api/comments/${id}/replies`, {
    author: "agent",
    body: "",
    diagram,
    map,
  });
  assert.equal(posted.status, 201);
  await post(run.url, "api/version", { version: 4, hash: "hash-of-v4" });
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  const carried = state.carried.find((c: { comment: { id: string } }) => c.comment.id === id);
  assert.deepEqual(carried?.comment.replies[0].map, map);
  const old = JSON.parse(await readFile(join(run.reviews, "v3.json"), "utf8"));
  assert.deepEqual(old.comments[0].replies[0].map, map);
});

/** Reads `agent` presence frames off a page's stream until `count` arrived. */
async function presenceFrames(res: Response, count: number) {
  const reader = res.body?.getReader();
  assert.ok(reader, "the stream has a body");
  const decoder = new TextDecoder();
  let text = "";
  const parsed = () =>
    text
      .split("\n\n")
      .filter((f) => f.startsWith("event: agent\n"))
      .map((f) => JSON.parse(/^data: (.*)$/m.exec(f)?.[1] ?? "null"));
  while (parsed().length < count) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return { frames: parsed(), text, reader };
}

test("presence: a long poll makes the agent listening until a grace after it ends", async (t) => {
  const dir = await tempDir(t);
  const host = await startServer({
    port: 0,
    idleMs: 60_000,
    load: fixedLoader(new Map([[dir, twoCommitState()]])),
    agentGraceMs: 150,
  });
  t.after(() => host.close());
  const { summary } = await host.register(registration(dir));
  const url = new URL(summary.url, host.url).href;

  const initial = await jsonOf(await fetch(new URL("api/state", url)));
  assert.equal(initial.agent.listening, false);
  assert.match(initial.agent.since, /^\d{4}-\d\d-\d\dT/);

  const page = await fetch(new URL("api/events/stream?since=0&presence=1", url));
  const polling = eventsOf(url, 0, 400);
  const seen = await presenceFrames(page, 3);
  await polling;
  assert.deepEqual(
    seen.frames.map((f: { listening: boolean }) => f.listening),
    [false, true, false],
  );
  // The page's own stream is not an agent, and presence frames carry no id, so a reconnecting
  // page resumes from the last event, not from a presence frame.
  assert.doesNotMatch(seen.text, /^id: /m);
  await seen.reader.cancel();

  const after = await jsonOf(await fetch(new URL("api/state", url)));
  assert.equal(after.agent.listening, false);
});

test("presence: an agent's stream counts as listening and never receives presence frames", async (t) => {
  const run = await start(t, twoCommitState());
  await post(run.url, "api/comments", newComment("first"));
  const agent = await fetch(new URL("api/events/stream?since=0&agent=1", run.url));
  const seen = await frames(agent, 1);
  assert.equal((await jsonOf(await fetch(new URL("api/state", run.url)))).agent.listening, true);
  assert.doesNotMatch(seen.text, /event: agent/);
  assert.deepEqual(
    seen.events.map((e) => e.data.type),
    ["comment"],
  );
});

test("presence: a follower that names neither role, such as an older page, is not an agent", async (t) => {
  const run = await start(t, twoCommitState());
  await post(run.url, "api/comments", newComment("first"));
  const stale = await fetch(new URL("api/events/stream?since=0", run.url));
  await frames(stale, 1);
  assert.equal((await jsonOf(await fetch(new URL("api/state", run.url)))).agent.listening, false);
});

test("presence: a read that returns at once, with news or a zero timeout, is not listening", async (t) => {
  const run = await start(t, twoCommitState());
  await post(run.url, "api/comments", newComment("first"));
  await eventsOf(run.url, 0, 5_000);
  await eventsOf(run.url, 1, 0);
  assert.equal((await jsonOf(await fetch(new URL("api/state", run.url)))).agent.listening, false);
});

test("resolving a thread of this version reaches the state, the event log and the report", async (t) => {
  const run = await start(t, twoCommitState());
  const { id } = await jsonOf(
    await post(run.url, "api/comments", { ...newComment("guard both?"), kind: "question" }),
  );
  const res = await post(run.url, "api/resolved", { comment: id, resolved: true });
  assert.equal(res.status, 200);
  assert.deepEqual((await jsonOf(res)).resolved, [id]);
  assert.deepEqual((await jsonOf(await fetch(new URL("api/state", run.url)))).resolved, [id]);
  const log = await eventsOf(run.url, 1, 0);
  assert.deepEqual(log.events, [{ seq: 2, type: "resolved", commentId: id, resolved: true }]);
  const items = await jsonOf(await fetch(new URL("api/report?format=json", run.url)));
  assert.equal(items.find((i: { id: string }) => i.id === id)?.resolved, true);
  const markdown = await (await fetch(new URL("api/report", run.url))).text();
  assert.match(markdown, new RegExp(`### ${id} [^]*?Resolved by the reviewer\\.`));
  // Resolving it again changes nothing, so the agent is not woken for it.
  await post(run.url, "api/resolved", { comment: id, resolved: true });
  assert.equal((await eventsOf(run.url, 2, 0)).events.length, 0);

  await post(run.url, "api/resolved", { comment: id, resolved: false });
  assert.deepEqual((await jsonOf(await fetch(new URL("api/state", run.url)))).resolved, []);
  await post(run.url, "api/resolved", { comment: id, resolved: true });
  await fetch(new URL(`api/comments/${id}`, run.url), { method: "DELETE" });
  assert.deepEqual((await jsonOf(await fetch(new URL("api/state", run.url)))).resolved, []);

  assert.equal(
    (await post(run.url, "api/resolved", { comment: "c_zzzzzz", resolved: true })).status,
    404,
  );
  assert.equal((await post(run.url, "api/resolved", { comment: id })).status, 400);
  assert.equal((await post(run.url, "api/resolved", { comment: "x", resolved: true })).status, 400);
});

test("a PUT that changes the words stamps editedAt, and a client cannot claim one", async (t) => {
  const run = await start(t, twoCommitState());
  const { id } = await jsonOf(await post(run.url, "api/comments", newComment("why drop old1?")));
  const state = await jsonOf(await fetch(new URL("api/state", run.url)));
  const saved = state.comments[0];
  const put = (body: unknown) =>
    fetch(new URL(`api/comments/${id}`, run.url), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const same = await jsonOf(await put({ ...saved, editedAt: "2000-01-01T00:00:00.000Z" }));
  assert.equal(same.editedAt, undefined);
  const changed = await jsonOf(await put({ ...saved, body: "why drop old1 here?" }));
  assert.match(changed.editedAt, /^\d{4}-\d\d-\d\dT/);
  assert.notEqual(changed.editedAt, "2000-01-01T00:00:00.000Z");
  const kept = await jsonOf(await put({ ...saved, body: "why drop old1 here?" }));
  assert.equal(kept.editedAt, changed.editedAt);
  await post(run.url, "api/end", {});
  const review = JSON.parse(await readFile(join(run.dir, "v3.json"), "utf8"));
  assert.equal(review.comments[0].editedAt, changed.editedAt);
});

test("a server with a listener open for longer than its idle time stays up until the review ends", async (t) => {
  const dir = await tempDir(t);
  const host = await serve(t, fixedLoader(new Map([[dir, twoCommitState()]])), 100);
  const { summary } = await host.register(registration(dir));
  const url = new URL(summary.url, host.url).href;
  let stopped = false;
  void host.closed.then(() => {
    stopped = true;
  });

  // Six polls one after another, well past the idle time, as a background listener makes them.
  for (let i = 0; i < 6; i++) await eventsOf(url, 0, 150);
  assert.equal(stopped, false);
  const waiting = eventsOf(url, 0, 30_000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(stopped, false);
  await fetch(new URL("api/end", url), { method: "POST" });
  const woken = await waiting;
  assert.equal(woken.events.at(-1)?.type, "ended");
  await host.closed;
});

test("presence: a handoff keeps the agent listening until its next listener is due", async (t) => {
  const dir = await tempDir(t);
  const host = await startServer({
    port: 0,
    idleMs: 60_000,
    load: fixedLoader(new Map([[dir, twoCommitState()]])),
    agentGraceMs: 50,
    handoffMs: 4_000,
  });
  t.after(() => host.close());
  const { summary } = await host.register(registration(dir));
  const url = new URL(summary.url, host.url).href;
  const listening = async () =>
    (await jsonOf(await fetch(new URL("api/state", url)))).agent.listening;
  const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  await eventsOf(url, 0, 20);
  await fetch(new URL("api/handoff", url), { method: "POST" });
  // Far past the grace, well inside the handoff, with room for a loaded machine.
  await after(500);
  assert.equal(await listening(), true);
  // A listener that comes and goes meanwhile does not cut the handoff short.
  await eventsOf(url, 0, 20);
  await after(300);
  assert.equal(await listening(), true);
  await after(4_000);
  assert.equal(await listening(), false);
});

test("pickup: only pages hear it, unknown and answered threads are left out, a reply drops it", async (t) => {
  const run = await start(t, twoCommitState());
  const { id } = await jsonOf(await post(run.url, "api/comments", newComment("first")));
  const page = await fetch(new URL("api/events/stream?since=0&presence=1", run.url));
  const reader = page.body?.getReader();
  assert.ok(reader);
  t.after(() => reader.cancel());

  const marked = await jsonOf(await post(run.url, "api/pickup", { ids: [id, "c_zzzzzz", 7] }));
  assert.deepEqual(marked, { pickedUp: [id] });
  assert.equal((await post(run.url, "api/pickup", {})).status, 400);
  // It is no event of the log, so a listener never reads it.
  const log = await eventsOf(run.url, 0, 0);
  assert.deepEqual(
    log.events.map((e: { type: string }) => e.type),
    ["comment"],
  );

  await post(run.url, `api/comments/${id}/replies`, { author: "reviewer", body: "Hello?" });
  assert.deepEqual((await jsonOf(await fetch(new URL("api/state", run.url)))).pickedUp, [id]);
  await post(run.url, `api/comments/${id}/replies`, { author: "agent", body: "Yes." });
  assert.deepEqual((await jsonOf(await fetch(new URL("api/state", run.url)))).pickedUp, []);
  const late = await jsonOf(await post(run.url, "api/pickup", { ids: [id] }));
  assert.deepEqual(late, { pickedUp: [] });
});

test("presence: a listener that rests shows the agent away and says so, until one returns", async (t) => {
  const dir = await tempDir(t);
  const host = await startServer({
    port: 0,
    idleMs: 60_000,
    load: fixedLoader(new Map([[dir, twoCommitState()]])),
    agentGraceMs: 50,
    handoffMs: 60_000,
  });
  t.after(() => host.close());
  const { summary } = await host.register(registration(dir));
  const url = new URL(summary.url, host.url).href;
  const agent = async () => (await jsonOf(await fetch(new URL("api/state", url)))).agent;

  await eventsOf(url, 0, 20);
  await fetch(new URL("api/handoff", url), { method: "POST" });
  await fetch(new URL("api/rest", url), { method: "POST" });
  // It said it is leaving, so no handoff holds it.
  const rested = await agent();
  assert.deepEqual([rested.listening, rested.rested], [false, true]);

  const back = eventsOf(url, 0, 400);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const returned = await agent();
  assert.deepEqual([returned.listening, returned.rested], [true, undefined]);
  await back;
});
