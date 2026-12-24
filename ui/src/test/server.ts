// A stand-in for the follow-me server at the network boundary: fetch answers per route and an
// EventSource the test pushes events into. Components, state and events run for real.

import type { ServerEvent, State } from "../lib/wire.ts";

export type Call = { readonly method: string; readonly path: string; readonly body: unknown };
type Handler = (call: Call) => unknown;
/** An event as the server writes it, before it is numbered. */
type EventBody = ServerEvent extends infer E ? (E extends unknown ? Omit<E, "seq"> : never) : never;

export type FakeServer = {
  readonly calls: Call[];
  /** Answers a route; return undefined from a handler for an empty 200. */
  on(method: string, path: string | RegExp, handler: Handler): void;
  /** Delivers one event to every open stream, as the server would after a write. */
  push(event: EventBody): void;
  /** Sends an `agent` presence frame to every open stream that asked for presence. */
  presence(listening: boolean, rested?: boolean): void;
  /** Sends a `pickup` frame naming these threads to every stream that asked for presence. */
  pickup(ids: readonly string[]): void;
  /** Sends a `draft` frame to every open stream that asked for presence. */
  draft(frame: unknown): void;
  /** The URLs of the streams opened so far. */
  readonly streams: string[];
  /** While down, every request fails as it does when nothing is listening. */
  setDown(down: boolean): void;
  /** Closes every open stream the way a dying server does. */
  drop(): void;
  restore(): void;
};

class FakeEventSource extends EventTarget {
  static readonly CLOSED = 2;
  static open = new Set<FakeEventSource>();
  readyState = 1;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeEventSource.open.add(this);
    FakeEventSource.opened.push(url);
  }
  static opened: string[] = [];
  close() {
    this.readyState = 2;
    FakeEventSource.open.delete(this);
  }
}

export function fakeServer(state: State): FakeServer {
  const calls: Call[] = [];
  const routes: { method: string; path: string | RegExp; handler: Handler }[] = [];
  let seq = state.seq;
  let down = false;
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  FakeEventSource.opened = [];
  const server: FakeServer = {
    calls,
    get streams() {
      return FakeEventSource.opened;
    },
    presence: (listening, rested) => {
      const data = JSON.stringify({ listening, since: new Date().toISOString(), rested });
      for (const source of FakeEventSource.open) {
        if (source.url.includes("presence=1")) {
          source.dispatchEvent(new MessageEvent("agent", { data }));
        }
      }
    },
    pickup: (ids) => {
      const data = JSON.stringify({ ids });
      for (const source of FakeEventSource.open) {
        if (source.url.includes("presence=1")) {
          source.dispatchEvent(new MessageEvent("pickup", { data }));
        }
      }
    },
    draft: (frame) => {
      const data = JSON.stringify(frame);
      for (const source of FakeEventSource.open) {
        if (source.url.includes("presence=1")) {
          source.dispatchEvent(new MessageEvent("draft", { data }));
        }
      }
    },
    on: (method, path, handler) => routes.unshift({ method, path, handler }),
    push: (event) => {
      seq += 1;
      const data = JSON.stringify({ ...event, seq });
      for (const source of FakeEventSource.open) {
        source.onmessage?.(new MessageEvent("message", { data }));
      }
    },
    setDown: (value) => {
      down = value;
    },
    drop: () => {
      for (const source of FakeEventSource.open) {
        source.readyState = FakeEventSource.CLOSED;
        source.onerror?.();
      }
    },
    restore: () => {
      globalThis.fetch = realFetch;
      Object.defineProperty(globalThis, "EventSource", {
        value: realEventSource,
        configurable: true,
        writable: true,
      });
      for (const source of [...FakeEventSource.open]) source.close();
    },
  };
  server.on("GET", "/api/state", () => state);
  globalThis.fetch = async (input, init) => {
    if (down) throw new TypeError("Failed to fetch");
    const url = new URL(String(input), location.href);
    const path = `${url.pathname.replace(/^\/s\/[^/]+/, "")}${url.search}`;
    const method = init?.method ?? "GET";
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const call = { method, path, body };
    calls.push(call);
    const route = routes.find(
      (r) =>
        r.method === method && (typeof r.path === "string" ? r.path === path : r.path.test(path)),
    );
    if (route === undefined)
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    return new Response(JSON.stringify(route.handler(call) ?? {}), { status: 200 });
  };
  // The fake implements only what the page uses, so it replaces the global without a type claim.
  Object.defineProperty(globalThis, "EventSource", {
    value: FakeEventSource,
    configurable: true,
    writable: true,
  });
  return server;
}
