import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { uploadsDir } from "./db/client";

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB

export type ImageKind = "png" | "jpeg" | "webp";

const MAGIC: Record<ImageKind, number[][]> = {
  png: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  jpeg: [[0xff, 0xd8, 0xff]],
  webp: [
    // "RIFF" .... "WEBP"
    [0x52, 0x49, 0x46, 0x46],
  ],
};

export function detectImageKind(buf: Buffer): ImageKind | null {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(Buffer.from(MAGIC.png[0]))) return "png";
  if (buf.subarray(0, 3).equals(Buffer.from(MAGIC.jpeg[0]))) return "jpeg";
  if (
    buf.subarray(0, 4).equals(Buffer.from(MAGIC.webp[0])) &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

export const IMAGE_CONTENT_TYPES: Record<ImageKind, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export const IMAGE_EXTENSIONS: Record<ImageKind, string> = {
  png: ".png",
  jpeg: ".jpg",
  webp: ".webp",
};

/**
 * Validate and store an uploaded image. Returns the stored filename.
 * Throws UploadError on validation failure.
 */
export function saveUploadImage(fileName: string, data: Buffer): string {
  if (data.length === 0) throw new UploadError("Empty file", 400);
  if (data.length > MAX_UPLOAD_BYTES) {
    throw new UploadError("File is larger than 8 MB", 413);
  }
  const kind = detectImageKind(data);
  if (!kind) {
    throw new UploadError("Only PNG, JPEG and WebP images are allowed", 415);
  }
  void fileName;
  const dir = uploadsDir();
  fs.mkdirSync(dir, { recursive: true });
  const stored = `${randomUUID()}${IMAGE_EXTENSIONS[kind]}`;
  fs.writeFileSync(path.join(/*turbopackIgnore: true*/ dir, stored), data);
  return stored;
}

export function readUpload(name: string): { data: Buffer; kind: ImageKind } | null {
  if (!/^[a-zA-Z0-9-]+\.(png|jpg|webp)$/.test(name)) return null;
  const filePath = path.join(/*turbopackIgnore: true*/ uploadsDir(), name);
  if (!fs.existsSync(filePath)) return null;
  const data = fs.readFileSync(filePath);
  const ext = path.extname(name).slice(1) as ImageKind | "jpg";
  const kind: ImageKind = ext === "jpg" ? "jpeg" : (ext as ImageKind);
  return { data, kind };
}

export function deleteUpload(name: string | null | undefined): void {
  if (!name) return;
  try {
    fs.unlinkSync(path.join(/*turbopackIgnore: true*/ uploadsDir(), name));
  } catch {
    // already gone
  }
}

export class UploadError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
