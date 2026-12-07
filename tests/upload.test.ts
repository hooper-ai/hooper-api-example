/**
 * Chunk arithmetic and resume. Cloud Storage rejects any chunk but the last that is not a multiple
 * of 256 KiB, with an error that does not say so.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHUNK_MULTIPLE, DEFAULT_CHUNK_SIZE, contentTypeFor, formatBytes, uploadChunked } from "../lib/hooper/upload";

/** The ranges `uploadChunked` would send for a file of this size. */
function ranges(total: number, chunkSize: number): string[] {
  const out: string[] = [];
  for (let offset = 0; offset < total; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, total);
    out.push(`bytes ${offset}-${end - 1}/${total}`);
  }
  return out;
}

describe("chunk ranges", () => {
  it("uses a default chunk that is a multiple of 256 KiB", () => {
    expect(DEFAULT_CHUNK_SIZE % CHUNK_MULTIPLE).toBe(0);
  });

  it("tiles the file with no gap or overlap", () => {
    const total = 20 * 1024 * 1024 + 12345;
    const parts = ranges(total, DEFAULT_CHUNK_SIZE);
    let expectedStart = 0;
    for (const part of parts) {
      const [, start, end] = part.match(/bytes (\d+)-(\d+)\//)!.map(Number);
      expect(start).toBe(expectedStart);
      expectedStart = end + 1;
    }
    expect(expectedStart).toBe(total);
  });

  it("makes every chunk but the last 256 KiB-aligned", () => {
    const total = 20 * 1024 * 1024 + 12345;
    const parts = ranges(total, DEFAULT_CHUNK_SIZE);
    for (const part of parts.slice(0, -1)) {
      const [, start, end] = part.match(/bytes (\d+)-(\d+)\//)!.map(Number);
      expect((end - start + 1) % CHUNK_MULTIPLE).toBe(0);
    }
  });

  it("sends a single range for a file smaller than one chunk", () => {
    expect(ranges(1024, DEFAULT_CHUNK_SIZE)).toEqual(["bytes 0-1023/1024"]);
  });
});

describe("contentTypeFor", () => {
  const file = (name: string, type = "") => ({ name, type }) as File;

  it("accepts the two supported types", () => {
    expect(contentTypeFor(file("game.mp4", "video/mp4"))).toBe("video/mp4");
    expect(contentTypeFor(file("game.mov", "video/quicktime"))).toBe("video/quicktime");
  });

  it("falls back to the extension when the browser gives no type", () => {
    expect(contentTypeFor(file("game.MP4"))).toBe("video/mp4");
    expect(contentTypeFor(file("game.MOV"))).toBe("video/quicktime");
  });

  it("rejects anything else", () => {
    expect(contentTypeFor(file("game.mkv", "video/x-matroska"))).toBeNull();
  });
});

describe("formatBytes", () => {
  it("scales units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(734_003_200)).toBe("700 MB");
  });
});

describe("uploadChunked", () => {
  /**
   * Storage that keeps only the first 256 KiB of the first chunk, as Cloud
   * Storage may, and says so in its 308's Range header.
   */
  function shortCommittingStorage(total: number) {
    const stored = new Uint8Array(total);
    let committed = 0;
    let shortened = false;
    const sent: string[] = [];
    const fetchStub = async (_url: string, init: { headers: Record<string, string>; body: Blob }) => {
      const range = init.headers["Content-Range"];
      sent.push(range);
      const [, start, end] = range.match(/bytes (\d+)-(\d+)\//)!.map(Number);
      const bytes = new Uint8Array(await init.body.arrayBuffer());
      if (start > committed) return new Response(null, { status: 308, headers: { Range: `bytes=0-${committed - 1}` } });
      let keepTo = end + 1;
      if (!shortened && end + 1 < total) {
        shortened = true;
        keepTo = start + CHUNK_MULTIPLE;
      }
      stored.set(bytes.subarray(0, keepTo - start), start);
      committed = Math.max(committed, keepTo);
      return committed >= total
        ? new Response("{}", { status: 200 })
        : new Response(null, { status: 308, headers: { Range: `bytes=0-${committed - 1}` } });
    };
    return { stored, sent, fetchStub, committed: () => committed };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("continues from what storage says it kept, not from where its chunk ended", async () => {
    const total = 3 * CHUNK_MULTIPLE + 100;
    const file = new Uint8Array(total).map((_, i) => i % 251);
    const storage = shortCommittingStorage(total);
    vi.stubGlobal("fetch", storage.fetchStub);

    await uploadChunked("https://storage.example.com/upload", new Blob([file]), { chunkSize: 2 * CHUNK_MULTIPLE });

    expect(storage.committed()).toBe(total);
    expect(storage.stored).toEqual(file);
    expect(storage.sent[1]).toBe(`bytes ${CHUNK_MULTIPLE}-${3 * CHUNK_MULTIPLE - 1}/${total}`);
  });
});
