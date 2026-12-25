// Reading git's bytes is shared with the CLI and server, so there is one decoder; the page's
// components reach it through here.
export { asLossyText, asText } from "../../../src/text.ts";
