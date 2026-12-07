import type { Metadata } from "next";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { publicConfig } from "@/lib/env";

export const metadata: Metadata = {
  title: "Hooper API example",
  description:
    "A working integration with the Hooper basketball video API: uploads, sessions, shots and corrections, groups, webhooks and billing.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading config here means a bad .env.local surfaces as one clear error on
  // every page, rather than a 401 several clicks later.
  let config = null;
  let configError: string | null = null;
  try {
    config = publicConfig();
  } catch (error) {
    configError = error instanceof Error ? error.message : String(error);
  }

  return (
    <html lang="en">
      <body className="min-h-screen bg-surface text-ink">
        {configError ? (
          <div className="border-b border-bad bg-bad-soft px-6 py-4">
            <p className="text-sm font-semibold text-bad">Configuration error</p>
            <pre className="mt-2 whitespace-pre-wrap text-xs text-bad">{configError}</pre>
          </div>
        ) : (
          <Nav config={config!} />
        )}
        <main className="mx-auto w-full max-w-6xl px-6 py-8">{children}</main>
      </body>
    </html>
  );
}
