/**
 * Branding rules must match the API's refusals, with the same `param`
 * (https://developer.hooper.gg/sessions#branding).
 */
import { describe, expect, it } from "vitest";
import { checkBranding, sniffImageType, urlProblem } from "../lib/hooper/branding";

const bytes = (...values: number[]) => new Uint8Array(values);

describe("checkBranding", () => {
  it("accepts a URL and an upload, one per image", () => {
    expect(
      checkBranding({
        cover: { url: "https://cdn.example.com/brand/cover.jpg" },
        logo: { upload_id: "up_7c1e0a" },
      }),
    ).toBeNull();
  });

  it("refuses an image sent as both, or as neither", () => {
    expect(
      checkBranding({ logo: { url: "https://cdn.example.com/l.png", upload_id: "up_1" } as never }),
    ).toMatchObject({ status: 400, code: "invalid_request", param: "branding.logo" });
    expect(checkBranding({ cover: {} as never })).toMatchObject({ param: "branding.cover" });
  });

  it("refuses an address that isn't public https", () => {
    expect(checkBranding({ cover: { url: "http://cdn.example.com/c.jpg" } })).toMatchObject({
      param: "branding.cover.url",
      message: "branding.cover.url rejected: url must use https",
    });
    expect(checkBranding({ logo: { url: "https://user:pw@cdn.example.com/l.png" } })).toMatchObject({
      param: "branding.logo.url",
    });
    expect(checkBranding({ logo: { url: "https://localhost/l.png" } })).toMatchObject({
      message: "branding.logo.url rejected: host resolves to a non-public address",
    });
  });

  it("refuses a URL over 2,048 characters", () => {
    const url = `https://cdn.example.com/${"a".repeat(2048)}.png`;
    expect(checkBranding({ cover: { url } })).toMatchObject({ param: "branding.cover.url" });
  });

  it("refuses a malformed upload id", () => {
    expect(checkBranding({ logo: { upload_id: "logo.png" } })).toMatchObject({
      param: "branding.logo.upload_id",
    });
  });
});

describe("urlProblem — the offline half of assert_public_https_url", () => {
  it("refuses private literals and accepts public hosts", () => {
    expect(urlProblem("https://10.0.0.5/x.png")).toBe("host resolves to a non-public address");
    expect(urlProblem("https://192.168.1.10/x.png")).toBe("host resolves to a non-public address");
    expect(urlProblem("https://169.254.169.254/latest")).toBe("host resolves to a non-public address");
    expect(urlProblem("https://172.20.0.1/x.png")).toBe("host resolves to a non-public address");
    expect(urlProblem("https://172.32.0.1/x.png")).toBeNull();
    expect(urlProblem("https://www.gstatic.com/webp/gallery3/1.png")).toBeNull();
  });
});

describe("sniffImageType — the format comes from the bytes", () => {
  it("reads PNG, JPEG and WebP", () => {
    expect(sniffImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0))).toBe("png");
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("jpg");
    const webp = new TextEncoder().encode("RIFF\0\0\0\0WEBP");
    expect(sniffImageType(webp)).toBe("webp");
  });

  it("refuses anything else, whatever its name says", () => {
    expect(sniffImageType(new TextEncoder().encode("GIF89a......"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("<html><body>"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WAVE"))).toBeNull();
  });
});
