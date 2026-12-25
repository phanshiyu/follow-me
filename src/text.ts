// Git's bytes travel as latin1 strings, one character a byte, so that all of them survive the trip
// and what is sent back is exactly what was given. They are read as text only to be shown, and this
// is where the CLI, the server and the page all do it. Pure.

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const LOSSY = new TextDecoder("utf-8", { ignoreBOM: true });

const bytesOf = (held: string) => Uint8Array.from(held, (c) => c.charCodeAt(0));

/**
 * The text a byte string spells in UTF-8. One that is not UTF-8 stays as it is, which reads a
 * Latin-1 file rightly, and so does one with a character no byte can be.
 */
export function asText(held: string): string {
  if (!/[\u0080-ÿ]/.test(held) || /[Ā-￿]/.test(held)) return held;
  try {
    return UTF8.decode(bytesOf(held));
  } catch {
    return held;
  }
}

/**
 * The same with U+FFFD for what is not UTF-8, which is how a ref's quote was stored before 0.18.
 * Only for matching such a quote.
 */
export function asLossyText(held: string): string {
  // Most lines are ASCII and read as they are; a ref is matched against every line of its file.
  return /[\u0080-\uffff]/.test(held) ? LOSSY.decode(bytesOf(held)) : held;
}
