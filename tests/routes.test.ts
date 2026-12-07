/**
 * The browser proxy forwards the documented `/v1` endpoints and nothing
 * else, and sends the public ones without your key.
 */
import { describe, expect, it } from "vitest";
import { isDocumentedRoute, isPublicRoute } from "../lib/hooper/routes";

describe("isDocumentedRoute", () => {
  it("allows every endpoint the demo shows", () => {
    const allowed = [
      ["POST", "/uploads"],
      ["POST", "/sessions"],
      ["GET", "/sessions/sess_18234"],
      ["DELETE", "/sessions/sess_18234"],
      ["GET", "/sessions/sess_18234/shots"],
      ["POST", "/sessions/sess_18234/shots/shot_a1b2/corrections"],
      ["POST", "/groups/grp_482/link"],
      ["GET", "/pricing"],
      ["GET", "/events/evt_1"],
      ["POST", "/webhook_endpoints/we_9/test"],
    ];
    for (const [method, path] of allowed) expect(isDocumentedRoute(method, path), `${method} ${path}`).toBe(true);
  });

  it("refuses anything else", () => {
    const refused = [
      ["GET", "/admin/users"],
      ["DELETE", "/balance"],
      ["PUT", "/sessions/sess_1"],
      ["GET", "/sessions/sess_1/../../admin"],
      ["GET", "/sessions/42"],
      ["POST", "/groups/grp_1/transfer"],
    ];
    for (const [method, path] of refused) expect(isDocumentedRoute(method, path), `${method} ${path}`).toBe(false);
  });
});

describe("isPublicRoute", () => {
  it("is only the two keyless GETs", () => {
    expect(isPublicRoute("GET", "/pricing")).toBe(true);
    expect(isPublicRoute("GET", "/stats")).toBe(true);
    expect(isPublicRoute("POST", "/pricing")).toBe(false);
    expect(isPublicRoute("GET", "/balance")).toBe(false);
  });
});
