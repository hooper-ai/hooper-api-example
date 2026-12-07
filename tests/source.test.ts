/**
 * Source-type derivation must match the API's
 * (https://developer.hooper.gg/sessions#sources). The asymmetry is the part
 * worth pinning: a Veo link declared as `url` is still routed to Veo, but a
 * non-Veo link declared as `veo` is an error.
 */
import { describe, expect, it } from "vitest";
import { buildSource, checkParts, deriveSource, isVeoHost, looksLikeWebPage } from "../lib/hooper/source";

describe("isVeoHost", () => {
  it("matches the two Veo hosts", () => {
    expect(isVeoHost("https://app.veo.co/matches/abc/")).toBe(true);
    expect(isVeoHost("https://c.veocdn.com/x/video.mp4")).toBe(true);
  });

  it("does not match lookalikes", () => {
    expect(isVeoHost("https://veo.co.evil.com/x")).toBe(false);
    expect(isVeoHost("https://cdn.customer.com/x.mp4")).toBe(false);
    expect(isVeoHost("not a url")).toBe(false);
    expect(isVeoHost("")).toBe(false);
  });
});

describe("deriveSource", () => {
  it("infers upload from an upload_id", () => {
    expect(deriveSource({ uploadId: "up_abc" }).resolved).toBe("upload");
  });

  it("errors when type=upload has no upload_id", () => {
    expect(deriveSource({ declared: "upload" }).error).toMatchObject({
      param: "source.upload_id",
    });
  });

  it("infers url from an ordinary https link", () => {
    expect(deriveSource({ url: "https://cdn.customer.com/x.mp4" }).resolved).toBe("url");
  });

  it("routes a Veo link to veo even when declared url", () => {
    expect(deriveSource({ declared: "url", url: "https://app.veo.co/matches/abc/" }).resolved).toBe(
      "veo",
    );
  });

  it("routes a Veo link to veo when no type is declared", () => {
    expect(deriveSource({ url: "https://c.veocdn.com/x/video.mp4" }).resolved).toBe("veo");
  });

  it("errors when veo is declared on a non-Veo host", () => {
    expect(deriveSource({ declared: "veo", url: "https://cdn.customer.com/x.mp4" }).error).toMatchObject({
      param: "source.type",
    });
  });

  it("errors when a url type has no url", () => {
    expect(deriveSource({ declared: "url" }).error).toMatchObject({ param: "source.url" });
  });
});

describe("buildSource", () => {
  it("omits type when the server should derive it", () => {
    expect(buildSource({ url: "https://cdn.customer.com/x.mp4" })).toEqual({
      url: "https://cdn.customer.com/x.mp4",
    });
  });

  it("builds each explicit form", () => {
    expect(buildSource({ declared: "upload", uploadId: "up_abc" })).toEqual({
      type: "upload",
      upload_id: "up_abc",
    });
    expect(buildSource({ declared: "veo", url: "https://app.veo.co/m/1/" })).toEqual({
      type: "veo",
      url: "https://app.veo.co/m/1/",
    });
  });
});

describe("looksLikeWebPage — links that always answer with HTML", () => {
  it("flags video pages", () => {
    expect(looksLikeWebPage("https://www.youtube.com/watch?v=abc")).toBe(true);
    expect(looksLikeWebPage("https://youtu.be/abc")).toBe(true);
    expect(looksLikeWebPage("https://vimeo.com/123")).toBe(true);
    expect(looksLikeWebPage("https://drive.google.com/file/d/abc/view")).toBe(true);
  });

  it("leaves file links alone, including share links that can serve the file", () => {
    expect(looksLikeWebPage("https://cdn.example.com/game.mp4")).toBe(false);
    expect(looksLikeWebPage("https://www.dropbox.com/s/abc/game.mp4?dl=1")).toBe(false);
    expect(looksLikeWebPage("https://drive.google.com/uc?export=download&id=abc")).toBe(false);
  });

  it("refuses a YouTube link as source_not_video before any submit", () => {
    expect(deriveSource({ url: "https://www.youtube.com/watch?v=abc" }).error).toMatchObject({
      code: "source_not_video",
      param: "source.url",
    });
  });
});

describe("checkParts", () => {
  const a = { url: "https://cdn.example.com/a.mp4" };
  const b = { url: "https://cdn.example.com/b.mp4" };

  it("accepts 2 to 10 distinct parts", () => {
    expect(checkParts([a, b])).toBeNull();
    expect(checkParts(Array.from({ length: 10 }, (_, i) => ({ url: `https://cdn.example.com/${i}.mp4` })))).toBeNull();
  });

  it("refuses one part, or more than ten", () => {
    expect(checkParts([a])).toMatchObject({ param: "source.parts", code: "parameter_invalid" });
    expect(
      checkParts(Array.from({ length: 11 }, (_, i) => ({ url: `https://cdn.example.com/${i}.mp4` }))),
    ).toMatchObject({ param: "source.parts" });
  });

  it("names the part that repeats", () => {
    expect(checkParts([a, b, a])).toMatchObject({ param: "source.parts.2" });
  });

  it("names the part whose source is wrong", () => {
    expect(checkParts([a, { type: "upload" } as never])).toMatchObject({ param: "source.parts.1.upload_id" });
  });
});
