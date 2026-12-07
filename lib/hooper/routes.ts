/**
 * The documented `/v1` endpoints, by method and path. The browser proxy
 * forwards these and nothing else, so a page can't be talked into calling
 * an endpoint the demo doesn't show.
 */
import type { Method } from "./client";

const ID = "[A-Za-z0-9_]+";

const ROUTES: [Method, RegExp][] = [
  ["POST", /^\/uploads$/],

  ["POST", /^\/sessions$/],
  ["GET", /^\/sessions$/],
  ["GET", new RegExp(`^/sessions/sess_${ID}$`)],
  ["DELETE", new RegExp(`^/sessions/sess_${ID}$`)],
  ["GET", new RegExp(`^/sessions/sess_${ID}/(highlights|shots|players)$`)],
  ["GET", new RegExp(`^/sessions/sess_${ID}/shots/shot_${ID}/corrections$`)],
  ["POST", new RegExp(`^/sessions/sess_${ID}/shots/shot_${ID}/corrections$`)],

  ["POST", /^\/groups$/],
  ["GET", /^\/groups$/],
  ["GET", new RegExp(`^/groups/grp_${ID}$`)],
  ["POST", new RegExp(`^/groups/grp_${ID}$`)],
  ["DELETE", new RegExp(`^/groups/grp_${ID}$`)],
  ["POST", new RegExp(`^/groups/grp_${ID}/(link|unlink)$`)],

  ["GET", /^\/balance$/],
  ["GET", /^\/usage$/],
  ["GET", /^\/pricing$/],
  ["GET", /^\/stats$/],

  ["POST", /^\/webhook_endpoints$/],
  ["GET", /^\/webhook_endpoints$/],
  ["GET", new RegExp(`^/webhook_endpoints/we_${ID}$`)],
  ["DELETE", new RegExp(`^/webhook_endpoints/we_${ID}$`)],
  ["POST", new RegExp(`^/webhook_endpoints/we_${ID}/test$`)],

  ["GET", /^\/events$/],
  ["GET", new RegExp(`^/events/evt_${ID}$`)],
];

/** Endpoints that take no API key. */
const PUBLIC: RegExp[] = [/^\/pricing$/, /^\/stats$/];

export function isDocumentedRoute(method: string, path: string): boolean {
  return ROUTES.some(([m, pattern]) => m === method && pattern.test(path));
}

export function isPublicRoute(method: string, path: string): boolean {
  return method === "GET" && PUBLIC.some((pattern) => pattern.test(path));
}
