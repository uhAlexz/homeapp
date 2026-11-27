import { LOGIN_BG_PRESETS } from "@/lib/constants";

export type ParsedLoginBackground =
  | { kind: "preset"; name: string }
  | { kind: "file"; file: string }
  | { kind: "unknown" };

/** Parse the stored login_background value ("preset:<name>" or "file:<name>"). */
export function parseLoginBackground(value: string): ParsedLoginBackground {
  if (value.startsWith("preset:")) {
    const name = value.slice("preset:".length);
    if ((LOGIN_BG_PRESETS as readonly string[]).includes(name)) {
      return { kind: "preset", name };
    }
    return { kind: "unknown" };
  }
  if (value.startsWith("file:")) {
    return { kind: "file", file: value.slice("file:".length) };
  }
  return { kind: "unknown" };
}
