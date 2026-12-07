/**
 * Browser-side upload strategies against the resumable `upload_url` that
 * `POST /v1/uploads` returns (a Google Cloud Storage resumable session).
 * https://developer.hooper.gg/uploads
 *
 * Runs in the browser on purpose: the bytes go straight from the user's
 * machine to storage and never transit this app or Hooper's API server.
 * Uploading from your own backend instead? See examples/node/upload-and-submit.mjs.
 *
 * Two constraints storage enforces and neither error message explains well:
 *   - the total bytes PUT must equal the `size` declared when the session was
 *     created, and the content type must match too;
 *   - every chunk except the last must be a multiple of 256 KiB.
 */

export const CHUNK_MULTIPLE = 256 * 1024;
export const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB

export type UploadStrategy = "single" | "chunked";

export type UploadProgress = {
  uploadedBytes: number;
  totalBytes: number;
  fraction: number;
  /** Chunk index, 0-based; null for a single-shot PUT. */
  chunk: number | null;
  note?: string;
};

export type UploadHandle = {
  /** Abort mid-flight — the demo's "simulate a dropped connection". */
  abort: () => void;
};

function assertChunkSize(size: number): void {
  if (size % CHUNK_MULTIPLE !== 0) {
    throw new Error(
      `chunk size must be a multiple of ${CHUNK_MULTIPLE} bytes (256 KiB); got ${size}`,
    );
  }
}

/** One request, whole file. Simplest path; no resume if it drops. */
export async function uploadSingleShot(
  uploadUrl: string,
  file: File | Blob,
  contentType: string,
  onProgress?: (p: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  onProgress?.({ uploadedBytes: 0, totalBytes: file.size, fraction: 0, chunk: null });
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: file,
    signal,
  });
  if (!response.ok) {
    throw new Error(`Storage rejected the upload (${response.status}): ${await response.text()}`);
  }
  onProgress?.({ uploadedBytes: file.size, totalBytes: file.size, fraction: 1, chunk: null });
}

/**
 * Ask storage how many bytes it already holds for this session.
 * 308 + `Range: bytes=0-N` → resume at N+1. 200/201 → already complete.
 */
export async function probeCommittedBytes(
  uploadUrl: string,
  totalBytes: number,
): Promise<{ complete: boolean; resumeAt: number }> {
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Range": `bytes */${totalBytes}` },
  });
  if (response.status === 200 || response.status === 201) {
    return { complete: true, resumeAt: totalBytes };
  }
  const range = response.headers.get("Range");
  if (!range) return { complete: false, resumeAt: 0 };
  const end = Number(range.split("-")[1]);
  return { complete: false, resumeAt: Number.isFinite(end) ? end + 1 : 0 };
}

/**
 * Chunked PUT with real progress, resuming from whatever storage already has.
 * This is the path the demo uses, because it is the reason to ask for a
 * resumable session in the first place.
 */
export async function uploadChunked(
  uploadUrl: string,
  file: File | Blob,
  options: {
    chunkSize?: number;
    startAt?: number;
    onProgress?: (p: UploadProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<void> {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  assertChunkSize(chunkSize);

  let offset = options.startAt ?? 0;
  let index = Math.floor(offset / chunkSize);
  options.onProgress?.({
    uploadedBytes: offset,
    totalBytes: file.size,
    fraction: file.size === 0 ? 1 : offset / file.size,
    chunk: index,
    note: offset > 0 ? `resuming at byte ${offset}` : undefined,
  });

  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Range": `bytes ${offset}-${end - 1}/${file.size}` },
      body: file.slice(offset, end),
      signal: options.signal,
    });

    // 308 Resume Incomplete is the success case for every chunk but the last.
    if (response.status !== 308 && !response.ok) {
      throw new Error(`Storage rejected chunk ${index} (${response.status}): ${await response.text()}`);
    }

    // Storage can keep less than a chunk: a 308's `Range: bytes=0-N` says
    // what it holds, and the next chunk starts at N+1. Storage exposes that
    // header to the page when the upload was created with the page's origin
    // (the proxy sends it); if it's unreadable, carry on from the chunk's end.
    const range = response.status === 308 ? response.headers.get("Range") : null;
    const kept = range ? Number(range.split("-")[1]) + 1 : NaN;
    offset = Number.isFinite(kept) && kept < end ? kept : end;
    index += 1;
    options.onProgress?.({
      uploadedBytes: offset,
      totalBytes: file.size,
      fraction: offset / file.size,
      chunk: index,
    });
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

/** Video content types `POST /v1/uploads` accepts, and the extension each maps to. */
export const ACCEPTED_CONTENT_TYPES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};

/**
 * Image content types `POST /v1/uploads` accepts, for a `branding` cover or
 * logo. An image upload is never used up: one logo can brand every session.
 */
export const IMAGE_CONTENT_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const GiB = 1024 * 1024 * 1024;
/** The largest video upload. A session accepts more than 10 GB only with `fps: 60`. */
export const MAX_UPLOAD_BYTES = 20 * GiB;
/** The largest video a session accepts at `fps: 30`… */
export const MAX_VIDEO_BYTES = 10 * GiB;
/** …and at `fps: 60`. */
export const FPS_60_MAX_VIDEO_BYTES = 20 * GiB;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** The size limit for a session's video at this `fps`. */
export function maxVideoBytes(fps: 30 | 60 = 30): number {
  return fps === 60 ? FPS_60_MAX_VIDEO_BYTES : MAX_VIDEO_BYTES;
}

/**
 * The length a video file states, read the way a browser player reads it.
 * Hooper reads the same header to size an upload's hold, so this previews
 * it. Resolves null when the browser can't read the file.
 */
export function readVideoDuration(file: Blob, timeoutMs = 5000): Promise<number | null> {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    let settled = false;
    const done = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    video.preload = "metadata";
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => done(null);
    video.src = url;
  });
}

export function contentTypeFor(file: File): string | null {
  if (file.type && file.type in ACCEPTED_CONTENT_TYPES) return file.type;
  const name = file.name.toLowerCase();
  if (name.endsWith(".mp4")) return "video/mp4";
  if (name.endsWith(".mov")) return "video/quicktime";
  return null;
}

export function imageContentTypeFor(file: File): string | null {
  if (file.type && file.type in IMAGE_CONTENT_TYPES) return file.type;
  const name = file.name.toLowerCase();
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".webp")) return "image/webp";
  return null;
}
