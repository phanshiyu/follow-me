// THIRD-PARTY-NOTICES.txt for the built page: the licence of every package whose code, styles or fonts the bundle
// holds, read from what the build put in it. A package with no licence text, or a licence not listed here, stops
// the build.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

export const NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";

/** A new licence waits for a person, who decides what its notice has to say. */
const ALLOWED = [
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MIT",
  "OFL-1.1",
  "Unlicense",
];

export type Bundled = { name: string; version: string; licence: string; texts: string[] };

/** One side of an OR, with every part of an AND. A nested expression is left to a person. */
function permitted(expression: string): boolean {
  const bare = expression.replace(/^\((.*)\)$/, "$1");
  if (bare.includes("(")) return false;
  return bare.split(" OR ").some((side) => side.split(" AND ").every((id) => ALLOWED.includes(id)));
}

/** The file's text. Throws with every package that cannot be listed. */
export function noticesText(packages: readonly Bundled[]): string {
  const problems = packages.flatMap(({ name, version, licence, texts }) => [
    ...(permitted(licence) ? [] : [`${name} ${version}: the licence "${licence}" is not allowed`]),
    ...(texts.length > 0 ? [] : [`${name} ${version}: no licence text`]),
  ]);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const rule = "-".repeat(100);
  const sorted = [...packages].sort((a, b) => (a.name < b.name ? -1 : 1));
  return [
    "follow-me's review page is built from other people's code and fonts, listed here with their licences.",
    "",
    ...sorted.flatMap((p) => [
      rule,
      `${p.name} ${p.version} (${p.licence})`.trim(),
      rule,
      "",
      ...p.texts,
      "",
    ]),
  ].join("\n");
}

/** The folder of the installed package a file is in, or null for a file of ours. */
function packageFolder(file: string): string | null {
  const found = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file.replace(/\\/g, "/"));
  return found?.[1] ?? null;
}

function field(value: unknown, key: string): string {
  if (typeof value !== "object" || value === null) return "";
  const found: unknown = Reflect.get(value, key);
  return typeof found === "string" ? found : "";
}

function read(folder: string): Bundled {
  const manifest: unknown = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const texts = readdirSync(folder)
    .filter((file) => /^(licen[cs]e|copying|notice|third[-_]party)/i.test(file))
    .sort()
    // Vite's file goes on to list what Vite itself bundles, none of which reaches the page.
    .map(
      (file) =>
        readFileSync(join(folder, file), "utf8").split("\n# Licenses of bundled dependencies")[0] ??
        "",
    )
    .map((text) => text.replace(/\r\n/g, "\n").trim());
  return {
    name: field(manifest, "name"),
    version: field(manifest, "version"),
    licence: field(manifest, "license"),
    texts,
  };
}

/** Components copied into ui/src/components/ui, so no installed package names them. */
function copied(): Bundled {
  const file = fileURLToPath(new URL("licences/shadcn-ui.txt", import.meta.url));
  return {
    name: "shadcn/ui",
    version: "",
    licence: "MIT",
    texts: [readFileSync(file, "utf8").trim()],
  };
}

/** An installed package's folder, found as Node would from `from`. */
function installed(name: string, from: string): string {
  const folder = join(from, "node_modules", name);
  if (existsSync(join(folder, "package.json"))) return folder;
  if (dirname(from) === from) throw new Error(`${name} is imported and not installed`);
  return installed(name, dirname(from));
}

/** The files a module stands for: itself, the packages a stylesheet of ours imports, or the tool that made it up. */
function folders(id: string, root: string): string[] {
  const file = id.split("?")[0] ?? id;
  // Vite and its bundler add small helpers of their own, under ids that start with a NUL.
  if (file.startsWith("\0")) {
    const tool = ["rolldown", "vite"].find((name) => file.includes(name));
    if (!tool)
      throw new Error(`the bundle holds ${JSON.stringify(file)}, which no package is known for`);
    return [installed(tool, root)];
  }
  const own = packageFolder(file);
  if (own !== null) return [own];
  if (!file.endsWith(".css")) return [];
  // Tailwind inlines what a stylesheet imports, so those packages are not modules of the build.
  return [...readFileSync(file, "utf8").matchAll(/@import\s+"((?:@[^/"]+\/)?[^./"][^/"]*)/g)].map(
    (m) => installed(m[1] ?? "", root),
  );
}

export function thirdPartyNotices(): Plugin {
  let root = "";
  return {
    name: "follow-me-notices",
    apply: "build",
    configResolved: (config) => {
      root = config.root;
    },
    generateBundle(_, bundle) {
      const found = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type === "chunk") {
          for (const id of output.moduleIds)
            for (const folder of folders(id, root)) found.add(folder);
        } else {
          for (const file of output.originalFileNames) {
            const folder = packageFolder(join(root, file));
            if (folder !== null) found.add(folder);
          }
        }
      }
      const packages = [...[...found].map(read), copied()];
      this.emitFile({ type: "asset", fileName: NOTICES_FILE, source: noticesText(packages) });
    },
  };
}
