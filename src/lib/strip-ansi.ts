// ANSI escape sequences (colors, cursor moves, erase-line) — docker logs from
// tty:true containers (e.g. itzg minecraft) carry them raw and render as junk.
const ANSI_ESCAPE = /[\x1b\x9b][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
// Control chars left after ANSI stripping (\r from itzg's line-erase, \x00-\x08 …); keep \t.
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g;

/** Strip ANSI escapes + leftover control chars from a container log line. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE, "").replace(CONTROL_CHARS, "");
}
