"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { PublicConfig } from "@/lib/env";
import { callApi } from "@/lib/browser-client";
import { formatCents, formatDuration } from "@/lib/hooper/cost";
import type { Balance, Pricing, Stats } from "@/lib/hooper/types";
import { formatBytes } from "@/lib/hooper/upload";
import { WirePanel, useExchangeLog } from "@/components/WirePanel";
import { Badge, Button, Card, KeyValue } from "@/components/ui";

export function SetupClient({ config }: { config: PublicConfig }) {
  const { exchanges, push } = useExchangeLog();
  const [balance, setBalance] = useState<Balance | null>(null);
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const result = await callApi<Balance>("GET", "/balance");
    push(result.exchange);
    setBalance(result.data);
    setError(result.error ? `${result.status} ${result.error.code}: ${result.error.message}` : null);
    setLoading(false);
  }, [push]);

  useEffect(() => {
    void load();
    void (async () => {
      // Public: the proxy sends these without your key.
      const [price, totals] = await Promise.all([
        callApi<Pricing>("GET", "/pricing"),
        callApi<Stats>("GET", "/stats"),
      ]);
      push(price.exchange);
      push(totals.exchange);
      if (price.ok) setPricing(price.data);
      if (totals.ok) setStats(totals.data);
    })();
  }, [load, push]);

  const expiry = balance?.soonest_expiry ? new Date(balance.soonest_expiry * 1000).toLocaleDateString() : "—";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-ink">Start here</h1>
        <p className="mt-1 max-w-2xl text-sm text-ink-soft">
          A working integration with the Hooper API. Every screen makes real calls and shows you the
          exact HTTP behind them — request, response, and a curl you can paste. If the balance below
          loads, your key is live and you can follow the steps.
        </p>
      </div>

      {config.mock ? (
        <Card>
          <p className="text-sm text-ink-soft">
            <Badge tone="warn">mock mode</Badge> Every response comes from fixtures in{" "}
            <code className="font-mono text-xs">lib/hooper/mock.ts</code>: no key, no network, no
            credit. Jobs finish in about 20 seconds. Set{" "}
            <code className="font-mono text-xs">HOOPER_API_KEY</code> and{" "}
            <code className="font-mono text-xs">HOOPER_MOCK=0</code> in{" "}
            <code className="font-mono text-xs">.env.local</code> to call the real API.
          </p>
        </Card>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Card
          title="Your credentials"
          subtitle="Read on this app's server and never sent to the browser — build yours the same way"
        >
          <KeyValue
            rows={[
              ["base url", config.baseUrl],
              [
                "api key",
                config.keyPreview ? (
                  <span className="flex items-center gap-2">
                    {config.keyPreview}
                    <Badge tone={config.keyEnvironment === "prod" ? "ok" : "warn"}>{config.keyEnvironment}</Badge>
                  </span>
                ) : (
                  <Badge tone="warn">not set</Badge>
                ),
              ],
              ["default group", config.group ?? "your organization's own group"],
              ["webhook url", config.webhookUrl ?? "not set"],
              [
                "webhook secret",
                config.hasWebhookSecret ? <Badge tone="ok">set</Badge> : <Badge tone="warn">not set</Badge>,
              ],
              [
                "password",
                config.passwordProtected ? <Badge tone="ok">DEMO_BASIC_AUTH</Badge> : <Badge tone="neutral">none</Badge>,
              ],
              ["mode", config.mock ? <Badge tone="warn">mock fixtures</Badge> : <Badge tone="ok">live</Badge>],
            ]}
          />
          {!config.mock && config.keyEnvironment && config.keyEnvironment !== "prod" ? (
            <p className="mt-3 rounded bg-warn-soft p-2 text-[11px] text-warn">
              Hooper issues <code className="font-mono">hk_prod_</code> keys. Any other key gets{" "}
              <code className="font-mono">401 wrong_environment</code> from production.
            </p>
          ) : null}
        </Card>

        <Card
          title="Your credits"
          subtitle="GET /v1/balance — what your organization has left to spend"
          actions={
            <Button variant="secondary" onClick={() => void load()} disabled={loading}>
              {loading ? "Loading…" : "Refresh"}
            </Button>
          }
        >
          {error ? (
            <p className="rounded bg-bad-soft p-3 font-mono text-xs text-bad">{error}</p>
          ) : balance ? (
            <KeyValue
              rows={[
                ["available", <strong key="a">{formatCents(balance.available_cents)}</strong>],
                ["on hold", formatCents(balance.held_cents)],
                ["credits", formatCents(balance.credit_cents)],
                ["flash rate", `${formatCents(balance.rate_cents_per_hour)} / hour`],
                ["pro rate", `${formatCents(balance.pro_rate_cents_per_hour)} / hour`],
                ["soonest expiry", expiry],
              ]}
            />
          ) : (
            <p className="text-sm text-ink-faint">Loading…</p>
          )}
          {balance ? (
            <p className="mt-3 border-t border-line pt-3 text-xs text-ink-soft">
              Every submit reserves an estimate as a <strong className="text-ink">hold</strong>, never
              more than what is <strong className="text-ink">available</strong> (credits minus open
              holds). Before processing, Hooper measures the video and resizes the hold to its real
              cost. A submit is refused with <code className="font-mono">402</code> only when nothing
              is available.
              {pricing ? ` Every account starts with ${formatCents(pricing.trial_credit_cents)} of free credit.` : ""}
            </p>
          ) : null}
        </Card>
      </div>

      {pricing ? (
        <Card
          title="The list price"
          subtitle="GET /v1/pricing — public, no key. Your own rate (above) can differ; it's locked on each session at submit."
        >
          <div className="grid gap-4 md:grid-cols-2">
            <div className="scroll-x">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-line text-[11px] uppercase text-ink-faint">
                    <th className="pb-2 font-medium">source</th>
                    <th className="pb-2 font-medium">fps</th>
                    <th className="pb-2 font-medium">×</th>
                    <th className="pb-2 font-medium">flash</th>
                    <th className="pb-2 font-medium">pro</th>
                  </tr>
                </thead>
                <tbody>
                  {pricing.rates.map((tier, index) => (
                    <tr key={`${tier.resolution}_${tier.fps}`} className="border-b border-line last:border-0">
                      <td className="py-1.5 font-mono text-xs">{tier.resolution === "2k" ? "above 1080p" : "≤ 1080p"}</td>
                      <td className="py-1.5 font-mono text-xs">{tier.fps}</td>
                      <td className="py-1.5 font-mono text-xs text-ink-soft">{tier.multiplier}</td>
                      <td className="py-1.5 font-mono text-xs">{formatCents(tier.rate_cents_per_hour)}/h</td>
                      <td className="py-1.5 font-mono text-xs">
                        {formatCents(pricing.pro_rates[index]?.rate_cents_per_hour)}/h
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <KeyValue
              rows={[
                ["free trial", `${formatCents(pricing.trial_credit_cents)} (${formatDuration(pricing.trial_seconds_of_video)} of video)`],
                ...pricing.regions.map(
                  (r) => [`region "${r.region}"`, `+${formatCents(r.fee_cents_per_hour)}/h of video`] as [string, string],
                ),
                ["credits expire", `${pricing.credit_expiry_months} months after purchase`],
                ["buy", `${formatCents(pricing.min_purchase_cents)} – ${formatCents(pricing.max_purchase_cents)}`],
                ["video limit", `${formatBytes(pricing.limits.max_video_bytes)} (${formatBytes(pricing.limits.fps_60_max_video_bytes)} with fps 60), up to ${pricing.limits.max_video_long_edge}×${pricing.limits.max_video_short_edge}`],
                ["rate limit", `${pricing.limits.requests_per_minute} requests/minute per key`],
                ...(stats ? [["Hooper so far", `${stats.games.toLocaleString()} games, ${stats.shots.toLocaleString()} shots`] as [string, string]] : []),
              ]}
            />
          </div>
        </Card>
      ) : null}

      <Card title="The whole integration">
        <ol className="space-y-3 text-sm text-ink-soft">
          <li>
            <strong className="text-ink">1.</strong>{" "}
            <Link href="/submit" className="text-brand-ink underline">
              Start a job
            </Link>{" "}
            — one <code className="font-mono text-xs">POST /v1/sessions</code>. Upload your own file,
            pass a URL you already host or a Veo link, or several videos of one game.
          </li>
          <li>
            <strong className="text-ink">2.</strong>{" "}
            <Link href="/webhooks" className="text-brand-ink underline">
              Get told when it finishes
            </Link>{" "}
            — register an endpoint and Hooper posts a signed event. Polling{" "}
            <code className="font-mono text-xs">GET /v1/sessions/&#123;id&#125;</code> works too, if
            you would rather not run a receiver.
          </li>
          <li>
            <strong className="text-ink">3.</strong>{" "}
            <Link href="/sessions" className="text-brand-ink underline">
              Use the results
            </Link>{" "}
            — highlights, shots and box scores, credited to your players. Send your reviewers&apos;
            shot corrections back, and they update the stats.
          </li>
          <li>
            <strong className="text-ink">4.</strong>{" "}
            <Link href="/usage" className="text-brand-ink underline">
              Reconcile what it cost
            </Link>{" "}
            — one metered row per job, in whole cents, with the rate that applied at the time.
          </li>
        </ol>
        <p className="mt-4 border-t border-line pt-3 text-xs text-ink-faint">
          Sending games to your teams in the Hooper app? <Link href="/groups" className="underline">Groups</Link>{" "}
          creates or links them. The <strong className="text-ink-soft">Wire</strong> panel at the
          bottom of every page shows the real requests this app just made. Nothing is illustrative.
        </p>
      </Card>

      <WirePanel exchanges={exchanges} />
    </div>
  );
}
