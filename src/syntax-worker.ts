// Parses .js, .ts and .json for the syntax gate, off the main thread. Parsing never runs the code.
//
// It only says "this parses". Whatever it cannot vouch for goes to the process checker in
// syntax.ts, whose verdict and message stand, so this may be too strict but never too lenient.

import { stripTypeScriptTypes } from "node:module";
import { compileFunction, SourceTextModule } from "node:vm";
import { parentPort } from "node:worker_threads";

export type ParseKind = "script" | "commonjs" | "module" | "typescript" | "json";
export type ParseRequest = {
  readonly kind: ParseKind;
  /** The file's bytes, one per character. */
  readonly bytes: string;
};
export type ParseAnswer = { readonly parses: boolean };

const WRAPPER = ["exports", "require", "module", "__filename", "__dirname"];
/** What node --check takes as reason to read a .js file as a module after all. */
const ONLY_IN_A_MODULE =
  /Cannot use import statement outside a module|Unexpected token 'export'|Cannot use 'import\.meta' outside a module|await is only valid in async functions/;

function asCommonJs(text: string): void {
  compileFunction(text, WRAPPER, { filename: "file" });
}

function asModule(text: string): void {
  new SourceTextModule(text, { identifier: "file" });
}

function asScript(text: string): void {
  try {
    asCommonJs(text);
  } catch (error) {
    if (!(error instanceof SyntaxError) || !ONLY_IN_A_MODULE.test(error.message)) throw error;
    asModule(text);
  }
}

function asTypeScript(text: string): void {
  try {
    stripTypeScriptTypes(text, { mode: "strip" });
  } catch (error) {
    // An enum or namespace parses but cannot be stripped, which is node's limit, not the file's.
    const code = error instanceof Error && "code" in error ? error.code : null;
    if (code !== "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") throw error;
  }
}

function parse(kind: ParseKind, bytes: string): void {
  // JSON.parse sees the bytes as the in-process checker does; node reads source files as UTF-8.
  if (kind === "json") {
    JSON.parse(bytes);
    return;
  }
  const text = Buffer.from(bytes, "latin1").toString("utf8");
  if (kind === "script") asScript(text);
  else if (kind === "commonjs") asCommonJs(text);
  else if (kind === "module") asModule(text);
  else asTypeScript(text);
}

parentPort?.on("message", ({ kind, bytes }: ParseRequest) => {
  let parses = true;
  try {
    parse(kind, bytes);
  } catch {
    parses = false;
  }
  parentPort?.postMessage({ parses } satisfies ParseAnswer);
});
