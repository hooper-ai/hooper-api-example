/**
 * Signature verification, checked against fixtures computed in Python from
 * the documented scheme, not by the TypeScript under test.
 *
 * That cross-language check is the point: the webhook contract's whole claim
 * is that verification code written in another language accepts what Hooper
 * sends. A TypeScript-only round-trip would prove nothing.
 */
import { describe, expect, it } from "vitest";
import { sign, verify } from "../lib/hooper/verify";
import fixtures from "./signature-fixtures.json";

describe("verify — against Python-generated fixtures", () => {
  for (const [index, item] of fixtures.cases.entries()) {
    it(`accepts fixture ${index} signed by the server`, async () => {
      const result = await verify(item.secret, item.body, item.header, { now: item.timestamp });
      expect(result.ok).toBe(true);
    });

    it(`reproduces fixture ${index}'s header byte for byte`, async () => {
      expect(await sign(item.secret, item.body, item.timestamp)).toBe(item.header);
    });

    it(`rejects fixture ${index} when the body is tampered with`, async () => {
      const result = await verify(item.secret, `${item.body} `, item.header, {
        now: item.timestamp,
      });
      expect(result).toMatchObject({ ok: false, reason: "mismatch" });
    });

    it(`rejects fixture ${index} under the wrong secret`, async () => {
      const result = await verify(`${item.secret}x`, item.body, item.header, {
        now: item.timestamp,
      });
      expect(result).toMatchObject({ ok: false, reason: "mismatch" });
    });
  }
});

describe("verify — timestamp tolerance", () => {
  const secret = "hws_prod_" + "E".repeat(43);
  const body = '{"id":"evt_42"}';
  const t = 1756224000;

  it("accepts at the edge of the window (299s)", async () => {
    const header = await sign(secret, body, t);
    expect((await verify(secret, body, header, { now: t + 299 })).ok).toBe(true);
  });

  it("accepts exactly 300s old", async () => {
    const header = await sign(secret, body, t);
    expect((await verify(secret, body, header, { now: t + 300 })).ok).toBe(true);
  });

  it("rejects 301s old as stale", async () => {
    const header = await sign(secret, body, t);
    expect(await verify(secret, body, header, { now: t + 301 })).toMatchObject({
      ok: false,
      reason: "stale",
    });
  });

  it("rejects a future timestamp beyond tolerance", async () => {
    const header = await sign(secret, body, t);
    expect(await verify(secret, body, header, { now: t - 301 })).toMatchObject({
      ok: false,
      reason: "stale",
    });
  });
});

describe("verify — malformed input", () => {
  const secret = "hws_prod_" + "F".repeat(43);

  it("reports a missing header", async () => {
    expect(await verify(secret, "{}", null)).toMatchObject({ ok: false, reason: "missing" });
  });

  it("reports a header with no t", async () => {
    expect(await verify(secret, "{}", "v1=abc")).toMatchObject({ ok: false, reason: "malformed" });
  });

  it("reports a header with no v1", async () => {
    expect(await verify(secret, "{}", "t=123")).toMatchObject({ ok: false, reason: "malformed" });
  });

  it("accepts when any one of several v1 values matches (rotation)", async () => {
    const t = 1756224000;
    const header = await sign(secret, "{}", t);
    const digest = header.split("v1=")[1];
    const multi = `t=${t},v1=${"0".repeat(64)},v1=${digest}`;
    expect((await verify(secret, "{}", multi, { now: t })).ok).toBe(true);
  });
});
