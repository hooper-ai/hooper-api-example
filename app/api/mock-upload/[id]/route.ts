/**
 * Stands in for the resumable upload URL when HOOPER_MOCK=1, so the
 * chunked-upload code path is exercised for real (Content-Range, 308s,
 * resume) without any cloud credentials. The rules are in putMockUpload.
 */
import { NextRequest, NextResponse } from "next/server";
import { putMockUpload } from "@/lib/hooper/mock";

export const dynamic = "force-dynamic";

export async function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const bytes = new Uint8Array(await req.arrayBuffer());
  const result = putMockUpload(id, req.headers.get("Content-Range"), bytes);
  return result.body === undefined
    ? new NextResponse(null, { status: result.status, headers: result.headers })
    : NextResponse.json(result.body, { status: result.status, headers: result.headers });
}
