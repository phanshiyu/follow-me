/**
 * A branch can commit symbolic links, so a path inside the reviewed repository may lead anywhere.
 * follow-me checks a path here before it reads, writes or removes under that repository.
 */

import { type Dirent, lstatSync, readdirSync, type Stats } from "node:fs";
import { join, relative, sep } from "node:path";

export class LinkedPathError extends Error {
  override readonly name = "LinkedPathError";
  constructor(path: string) {
    super(
      `${path} is a symbolic link, and follow-me does not read, write or delete through one in a repository: a branch can commit it to reach files elsewhere. Remove the link, or check out a branch without it`,
    );
  }
}

/** What is at the path itself, not where it leads; undefined when nothing can be there. */
function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    // A parent is a plain file, so whatever uses the path fails by itself.
    if (error instanceof Error && "code" in error && error.code === "ENOTDIR") return undefined;
    throw error;
  }
}

/**
 * Throws when any part of `path` below `root` is a symbolic link. The parts of `root` are the
 * user's own and pass, as do parts that do not exist yet.
 */
export function refuseLinks(root: string, path: string): void {
  let at = root;
  for (const part of relative(root, path).split(sep)) {
    at = join(at, part);
    const entry = entryAt(at);
    if (entry === undefined) return;
    if (entry.isSymbolicLink()) throw new LinkedPathError(at);
  }
}

/**
 * refuseLinks for a file of follow-me's own, from its .follow-me folder down. A path with no
 * such folder is not inside a reviewed repository, and passes.
 */
export function refuseStateLinks(path: string): void {
  const parts = path.split(sep);
  const state = parts.lastIndexOf(".follow-me");
  if (state !== -1) refuseLinks(parts.slice(0, state).join(sep) || sep, path);
}

/** The entries of a folder, or none when another process removed it in the meantime. */
function listed(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

/**
 * refuseLinks for a folder below `root` and everything inside it. `see` is shown every other
 * entry, before anything under it, and throws to refuse one.
 */
export function refuseLinksWithin(
  root: string,
  dir: string,
  see: (name: string, path: string) => void,
): void {
  refuseLinks(root, dir);
  if (entryAt(dir)?.isDirectory() !== true) return;
  const walk = (folder: string): void => {
    for (const entry of listed(folder)) {
      const path = join(folder, entry.name);
      if (entry.isSymbolicLink()) throw new LinkedPathError(path);
      see(entry.name, path);
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(dir);
}
