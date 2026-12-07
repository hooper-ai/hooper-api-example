"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { PublicConfig } from "@/lib/env";
import { HooperLogo } from "./HooperLogo";

const LINKS = [
  { href: "/", label: "Setup" },
  { href: "/submit", label: "Submit" },
  { href: "/sessions", label: "Sessions" },
  { href: "/groups", label: "Groups" },
  { href: "/webhooks", label: "Webhooks" },
  { href: "/usage", label: "Usage" },
];

export function Nav({ config }: { config: PublicConfig }) {
  const pathname = usePathname();
  const host = (() => {
    try {
      return new URL(config.baseUrl).host;
    } catch {
      return config.baseUrl;
    }
  })();

  return (
    <header className="border-b border-line bg-surface-sunken">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-6 py-3">
        <Link href="/" className="flex items-center gap-2.5" aria-label="Hooper API example — home">
          <HooperLogo className="h-5 w-auto text-ink" />
          <span className="text-sm font-semibold tracking-tight text-brand-ink">API example</span>
        </Link>
        <nav className="flex flex-wrap items-center gap-1">
          {LINKS.map((link) => {
            const active =
              link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`rounded px-2.5 py-1 text-sm transition-colors ${
                  active
                    ? "bg-brand-soft font-medium text-brand-ink"
                    : "text-ink-soft hover:bg-surface-raised hover:text-ink"
                }`}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2 font-mono text-[11px] text-ink-faint">
          {config.mock ? (
            <span
              className="rounded bg-warn-soft px-1.5 py-0.5 font-semibold text-warn"
              title="Fixtures: no key, no network, no credit"
            >
              MOCK
            </span>
          ) : (
            <>
              <span
                className="rounded bg-bad-soft px-1.5 py-0.5 font-semibold text-bad"
                title="Real API, real credit: a submit holds money"
              >
                LIVE
              </span>
              <span>{host}</span>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
