/**
 * A connection left idle can close just as the next request is sent on it, which fails the request.
 * The CLI must not reuse one, and the server must not close one in the middle of ordinary work.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { test } from "node:test";
import { listSessions, postChecks } from "../src/host.ts";
import { isPlanVersion } from "../src/plan.ts";
import { isSessionId, startServer } from "../src/server.ts";

/** A server whose end of every idle connection is closing: a second request on one is dropped. */
async function closingServer(onRequest: (path: string) => void): Promise<{
  readonly port: number;
  close(): Promise<void>;
}> {
  const used = new WeakSet<Socket>();
  const server = createServer((req, res) => {
    if (used.has(req.socket)) {
      req.socket.destroy();
      return;
    }
    used.add(req.socket);
    onRequest(req.url ?? "");
    req.resume();
    req.on("end", () => res.end("[]"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    port: address.port,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

test("a CLI call never rides on a connection the server is closing", async (t) => {
  const asked: string[] = [];
  const server = await closingServer((path) => asked.push(path));
  t.after(server.close);
  const [id, version] = ["0123456789ab", 1];
  assert.ok(isSessionId(id) && isPlanVersion(version));
  const summary = {
    id,
    url: `/s/${id}/`,
    repo: "repo",
    branch: "feat",
    mode: "split",
    version,
    comments: 0,
    openedAt: new Date(0).toISOString(),
  } as const;
  await listSessions(server.port);
  await postChecks(server.port, summary);
  await listSessions(server.port);
  await postChecks(server.port, summary);
  assert.equal(asked.length, 4);
});

/** The status line of each of two requests on one connection, `idleMs` apart. */
async function twice(port: number, idleMs: number): Promise<string[]> {
  const socket = connect(port, "127.0.0.1");
  const statuses: string[] = [];
  const ask = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const lost = () => reject(new Error("the server closed the idle connection"));
      socket.once("end", lost);
      socket.once("data", (data) => {
        socket.off("end", lost);
        statuses.push(data.toString().split("\r\n")[0] ?? "");
        resolve();
      });
      socket.write(`GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
    });
  try {
    await ask();
    await new Promise((resolve) => setTimeout(resolve, idleMs));
    assert.equal(socket.readableEnded, false, "the server closed the idle connection");
    await ask();
  } finally {
    socket.destroy();
  }
  return statuses;
}

test("the server keeps a connection open through a pause in the work", async (t) => {
  const host = await startServer({
    port: 0,
    idleMs: 60_000,
    load: () => Promise.reject(new Error("no session is loaded here")),
  });
  t.after(() => host.close());
  // Past the five seconds Node's server would wait by itself.
  assert.deepEqual(await twice(host.port, 7_000), ["HTTP/1.1 200 OK", "HTTP/1.1 200 OK"]);
});
