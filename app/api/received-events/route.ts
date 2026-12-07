/** Reads the local delivery log for the /webhooks page. */
import { NextResponse } from "next/server";
import { clear, list } from "@/lib/hooper/events-store";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ object: "list", data: list() });
}

export async function DELETE() {
  clear();
  return NextResponse.json({ cleared: true });
}
