/**
 * Optional HTTP basic auth for a deployed copy of this app.
 *
 * The `/v1` proxy calls Hooper with YOUR key for whoever can load the page,
 * so a deployment that holds a live key must not be public. Set
 * DEMO_BASIC_AUTH=user:password and every page and API route asks for it,
 * except the webhook receiver: Hooper must reach that one, and it proves
 * itself with a signature instead.
 *
 * This reads process.env directly (rather than through lib/env.ts) because
 * it runs before every request and must not fail when the rest of the
 * configuration is invalid — the pages show that error themselves.
 */
import { NextResponse, type NextRequest } from "next/server";

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function middleware(req: NextRequest) {
  const expected = process.env.DEMO_BASIC_AUTH;
  if (!expected) return NextResponse.next();

  const header = req.headers.get("authorization") ?? "";
  if (header.startsWith("Basic ")) {
    let supplied = "";
    try {
      supplied = atob(header.slice("Basic ".length));
    } catch {
      /* not base64: refused below */
    }
    if (safeEqual(supplied, expected)) return NextResponse.next();
  }
  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Hooper API example", charset="UTF-8"' },
  });
}

export const config = {
  // Everything except the webhook receiver and static assets.
  matcher: ["/((?!api/webhooks/hooper|_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png).*)"],
};
