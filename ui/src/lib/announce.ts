/** One polite live region for the whole page. announce() replaces its text so screen readers read it once. */
let region: HTMLElement | null = null;

function regionOf(): HTMLElement {
  if (region?.isConnected) return region;
  const el = document.createElement("div");
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.className = "sr-only";
  el.dataset.announcer = "";
  document.body.append(el);
  region = el;
  return el;
}

/** Say `text` to screen-reader users without moving focus. */
export function announce(text: string): void {
  const el = regionOf();
  el.textContent = "";
  window.setTimeout(() => {
    el.textContent = text;
  }, 50);
}
