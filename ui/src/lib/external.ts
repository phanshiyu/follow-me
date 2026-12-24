// A store outside React that components subscribe to through a selector, so a change renders only
// the components whose slice of it changed.

import { useRef, useSyncExternalStore } from "react";

export type Source<T> = {
  get(): T;
  subscribe(listener: () => void): () => void;
};

export type Store<T> = Source<T> & {
  set(next: (current: T) => T): void;
};

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set: (next) => {
      const to = next(value);
      if (Object.is(to, value)) return;
      value = to;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** What `select` reads off the store; the component renders again only when `same` says no. */
export function useSelect<T, S>(
  source: Source<T>,
  select: (value: T) => S,
  same: (a: S, b: S) => boolean = Object.is,
): S {
  const last = useRef<{ value: T; select: (value: T) => S; result: S } | null>(null);
  return useSyncExternalStore(source.subscribe, () => {
    const value = source.get();
    const held = last.current;
    if (held !== null && held.value === value && held.select === select) return held.result;
    const next = select(value);
    const result = held !== null && same(held.result, next) ? held.result : next;
    last.current = { value, select, result };
    return result;
  });
}

/** Two lists with the same items in the same order. */
export function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((item, i) => Object.is(item, b[i])));
}

/**
 * `compute` once for each change of what `deps` names, however many components ask. A page holds
 * one review, so the last answer is the only one worth keeping.
 */
export function memoBy<A, R>(
  deps: (arg: A) => readonly unknown[],
  compute: (arg: A) => R,
): (arg: A) => R {
  let last: { readonly deps: readonly unknown[]; readonly result: R } | null = null;
  return (arg) => {
    const now = deps(arg);
    if (last !== null && sameList(last.deps, now)) return last.result;
    const result = compute(arg);
    last = { deps: now, result };
    return result;
  };
}
