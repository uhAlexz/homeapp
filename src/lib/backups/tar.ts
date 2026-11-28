/**
 * Minimal ustar (POSIX.1-1988) writer/reader used for demo-mode archives.
 * Real backups are produced by `tar` inside the helper container; this
 * implementation exists so demo mode (and tests) can emit real, compatible
 * .tar archives without shelling out.
 *
 * Layout per entry: a 512-byte header, then data padded to a 512 multiple.
 * Names longer than 100 bytes split into prefix/name at a "/" boundary.
 * The archive ends with two 512-byte zero blocks.
 */

const BLOCK = 512;

export interface TarEntryInput {
  /** Archive path (posix separators). Trailing "/" or `dir: true` marks a directory. */
  name: string;
  /** File contents; ignored for directories. */
  data?: Buffer | string;
  /** Unix mode bits (default 0o644 files, 0o755 dirs). */
  mode?: number;
  /** Modification time; default now. */
  mtime?: number | Date;
  /** Force a directory entry even without a trailing slash. */
  dir?: boolean;
}

export interface ParsedTarEntry {
  name: string;
  typeflag: string;
  mode: number;
  size: number;
  mtime: number;
  /** Empty for directories. */
  data: Buffer;
}

function writeString(buf: Buffer, offset: number, length: number, value: string): void {
  const bytes = Buffer.from(value, "utf8");
  bytes.copy(buf, offset, 0, Math.min(bytes.length, length));
}

/** Octal field: zero-padded digits + NUL, exactly `length` bytes. */
function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const digits = Math.floor(value).toString(8).padStart(length - 1, "0");
  buf.write(digits.slice(-(length - 1)), offset, length - 1, "ascii");
  buf[offset + length - 1] = 0;
}

function readString(buf: Buffer, offset: number, length: number): string {
  const nul = buf.indexOf(0, offset);
  const end = nul === -1 ? offset + length : Math.min(nul, offset + length);
  return buf.subarray(offset, end).toString("utf8");
}

function readOctal(buf: Buffer, offset: number, length: number): number {
  const raw = readString(buf, offset, length).trim();
  return raw === "" ? 0 : parseInt(raw, 8);
}

/** Normalized posix name; throws on segments a tar can't safely hold. */
function normalizeName(name: string): string {
  const cleaned = name.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "");
  if (!cleaned) throw new Error("Tar entry name is empty.");
  if (cleaned.split("/").some((seg) => seg === "..")) {
    throw new Error(`Tar entry name "${name}" must not contain "..".`);
  }
  return cleaned;
}

/** Split a long name into ustar prefix/name fields; throws when unsplittable. */
function splitName(name: string): { name: string; prefix: string } {
  if (Buffer.byteLength(name, "utf8") <= 100) return { name, prefix: "" };
  // Try splits at every "/", preferring the longest fitting prefix.
  const parts = name.split("/");
  for (let i = parts.length - 1; i > 0; i--) {
    const prefix = parts.slice(0, i).join("/");
    const leaf = parts.slice(i).join("/");
    if (Buffer.byteLength(prefix, "utf8") <= 155 && Buffer.byteLength(leaf, "utf8") <= 100) {
      return { name: leaf, prefix };
    }
  }
  throw new Error(`Tar entry name is too long: ${name.slice(0, 60)}…`);
}

function header(entry: { name: string; size: number; mode: number; mtime: number; typeflag: string }): Buffer {
  const { name, prefix } = splitName(entry.name);
  const buf = Buffer.alloc(BLOCK, 0);
  writeString(buf, 0, 100, name);
  writeOctal(buf, 100, 8, entry.mode);
  writeOctal(buf, 108, 8, 0); // uid
  writeOctal(buf, 116, 8, 0); // gid
  writeOctal(buf, 124, 12, entry.size);
  writeOctal(buf, 136, 12, entry.mtime);
  // checksum field counts as spaces while summing
  buf.fill(0x20, 148, 156);
  buf.write(entry.typeflag, 156, 1, "ascii");
  buf.write("ustar", 257, 5, "ascii");
  buf[262] = 0;
  buf.write("00", 263, 2, "ascii");
  writeString(buf, 265, 32, "home");
  writeString(buf, 297, 32, "home");
  writeString(buf, 345, 155, prefix);
  let sum = 0;
  for (const byte of buf) sum += byte;
  const chk = sum.toString(8).padStart(6, "0");
  buf.write(chk, 148, 6, "ascii");
  buf[154] = 0;
  buf[155] = 0x20;
  return buf;
}

function mtimeSeconds(mtime: number | Date | undefined): number {
  if (mtime === undefined) return Math.floor(Date.now() / 1000);
  return Math.floor((mtime instanceof Date ? mtime.getTime() : mtime) / 1000);
}

/**
 * Build a tar archive. Parent directories are emitted automatically ('5')
 * before their first child; files are '0'. Entry order is preserved.
 */
export function buildTar(entries: TarEntryInput[]): Buffer {
  const chunks: Buffer[] = [];
  const dirsEmitted = new Set<string>();

  const emitDir = (name: string, mode = 0o755, mtime?: number | Date) => {
    const n = normalizeName(name).replace(/\/+$/, "");
    if (!n || dirsEmitted.has(n)) return;
    dirsEmitted.add(n);
    chunks.push(header({ name: `${n}/`, size: 0, mode, mtime: mtimeSeconds(mtime), typeflag: "5" }));
  };

  const emitParents = (name: string, mtime?: number | Date) => {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) {
      emitDir(parts.slice(0, i).join("/"), 0o755, mtime);
    }
  };

  for (const raw of entries) {
    const isDir = raw.dir === true || raw.name.endsWith("/");
    const name = normalizeName(raw.name).replace(/\/+$/, "");
    if (!name) continue;
    emitParents(name, raw.mtime);
    if (isDir) {
      emitDir(name, raw.mode ?? 0o755, raw.mtime);
      continue;
    }
    const data = typeof raw.data === "string" ? Buffer.from(raw.data, "utf8") : (raw.data ?? Buffer.alloc(0));
    chunks.push(header({ name, size: data.length, mode: raw.mode ?? 0o644, mtime: mtimeSeconds(raw.mtime), typeflag: "0" }));
    chunks.push(data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(chunks);
}

/**
 * Parse a tar buffer back into entries. Verifies each header checksum, so a
 * corrupt archive throws — used by tests to round-trip `buildTar` output.
 */
export function parseTarEntries(buf: Buffer): ParsedTarEntry[] {
  const out: ParsedTarEntry[] = [];
  let offset = 0;
  while (offset + BLOCK <= buf.length) {
    const head = buf.subarray(offset, offset + BLOCK);
    if (head.every((b) => b === 0)) break; // zero block: end of archive
    const stored = readOctal(head, 148, 8);
    const check = Buffer.from(head);
    check.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of check) sum += byte;
    if (sum !== stored) {
      throw new Error(`Bad tar checksum at offset ${offset} (stored ${stored}, computed ${sum}).`);
    }
    const name = readString(head, 0, 100);
    const prefix = readString(head, 345, 155);
    const size = readOctal(head, 124, 12);
    const entry: ParsedTarEntry = {
      name: prefix ? `${prefix}/${name}` : name,
      typeflag: readString(head, 156, 1) || "0",
      mode: readOctal(head, 100, 8),
      size,
      mtime: readOctal(head, 136, 12),
      data: buf.subarray(offset + BLOCK, offset + BLOCK + size),
    };
    out.push(entry);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return out;
}
