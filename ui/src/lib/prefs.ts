// The reviewer's own settings, kept in localStorage for every session on this machine.

import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";

/** The key the pre-paint script in index.html reads too; keep the two in step. */
export const THEME_KEY = "follow-me:theme";
const KEYS_KEY = "follow-me:single-keys";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A browser that blocks storage keeps the choice for this page only.
  }
  window.dispatchEvent(new Event("follow-me:prefs"));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("follow-me:prefs", onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener("follow-me:prefs", onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function loadTheme(): Theme {
  const saved = read(THEME_KEY);
  return saved === "light" || saved === "dark" ? saved : "system";
}

const darkScheme = () => window.matchMedia("(prefers-color-scheme: dark)");

/** Puts .dark on the page for Dark, or for System when the OS is dark. */
export function applyTheme(theme: Theme = loadTheme()): void {
  const dark = theme === "dark" || (theme === "system" && darkScheme().matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

export function saveTheme(theme: Theme): void {
  write(THEME_KEY, theme);
  applyTheme(theme);
}

/** Keeps the page's theme following the setting, and the OS while the setting is System. */
export function followTheme(): () => void {
  const scheme = darkScheme();
  const apply = () => applyTheme();
  apply();
  scheme.addEventListener("change", apply);
  const off = subscribe(apply);
  return () => {
    scheme.removeEventListener("change", apply);
    off();
  };
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, loadTheme);
}

/** Whether keys with no modifier (j, k, v, ?) act on the page; on unless the reviewer turned them off. */
export function loadSingleKeys(): boolean {
  return read(KEYS_KEY) !== "off";
}

export function saveSingleKeys(on: boolean): void {
  write(KEYS_KEY, on ? "on" : "off");
}

export function useSingleKeys(): boolean {
  return useSyncExternalStore(subscribe, loadSingleKeys);
}

const HINT_KEY = "follow-me:first-run-hint";

/** Whether the first-run hint has done its job: the reviewer picked a line or dismissed it. */
export function loadHintSeen(): boolean {
  return read(HINT_KEY) === "seen";
}

export function saveHintSeen(): void {
  write(HINT_KEY, "seen");
}

export function useHintSeen(): boolean {
  return useSyncExternalStore(subscribe, loadHintSeen);
}
