"use client";

import { useCallback, useState } from "react";
import { toCurl, type BrowserExchange } from "@/lib/browser-client";
import { Badge, type Tone } from "./ui";
import { CodeBlock } from "./CodeBlock";

function statusTone(status: number): Tone {
  if (status >= 200 && status < 300) return "ok";
  if (status === 402 || status === 429) return "warn";
  if (status >= 400) return "bad";
  return "neutral";
}

function pretty(value: unknown): string {
  if (value === null || value === undefined) return "(no body)";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

/**
 * The teaching device: every action in this app renders the exchange it made,
 * so the screen doubles as documentation for the call behind it.
 */
export function WirePanel({
  exchanges,
  title = "Wire",
}: {
  exchanges: BrowserExchange[];
  title?: string;
}) {
  const [selected, setSelected] = useState(0);
  const [tab, setTab] = useState<"response" | "request" | "curl">("response");

  if (exchanges.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-line p-4">
        <p className="text-xs text-ink-faint">
          {title} — nothing yet. Make a call and the exact HTTP exchange shows up here.
        </p>
      </div>
    );
  }

  const index = Math.min(selected, exchanges.length - 1);
  const exchange = exchanges[index];

  return (
    <div className="rounded-lg border border-line bg-surface-raised">
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <span className="text-xs font-semibold text-ink">{title}</span>
        {exchanges.length > 1 ? (
          <select
            value={index}
            onChange={(event) => setSelected(Number(event.target.value))}
            className="rounded border border-line px-1.5 py-0.5 font-mono text-[11px] text-ink-soft"
          >
            {exchanges.map((item, i) => (
              <option key={`${item.at}-${i}`} value={i}>
                {item.method} {item.path} → {item.status}
              </option>
            ))}
          </select>
        ) : null}
        <Badge tone={statusTone(exchange.status)}>{exchange.status}</Badge>
        <span className="font-mono text-[11px] text-ink-faint">{exchange.durationMs}ms</span>
        <div className="ml-auto flex gap-1">
          {(["response", "request", "curl"] as const).map((name) => (
            <button
              key={name}
              onClick={() => setTab(name)}
              className={`rounded px-2 py-0.5 text-[11px] ${
                tab === name ? "bg-brand-soft font-medium text-brand-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      </header>

      <div className="px-3 py-2">
        <p className="mb-2 break-all font-mono text-[11px] text-ink-faint">
          {exchange.method} {exchange.url}
        </p>

        {tab === "response" ? (
          <>
            {Object.keys(exchange.responseHeaders).length > 0 ? (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {Object.entries(exchange.responseHeaders).map(([name, value]) => (
                  <Badge key={name} tone={name === "idempotent-replayed" ? "info" : "neutral"}>
                    {name}: {value}
                  </Badge>
                ))}
              </div>
            ) : null}
            <CodeBlock text={pretty(exchange.responseBody)} />
          </>
        ) : null}

        {tab === "request" ? (
          <CodeBlock
            text={[
              Object.entries(exchange.requestHeaders)
                .map(([name, value]) => `${name}: ${value}`)
                .join("\n"),
              pretty(exchange.requestBody),
            ].join("\n\n")}
          />
        ) : null}

        {tab === "curl" ? (
          <CodeBlock text={toCurl(exchange)} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Small hook so each page can keep its own exchange history.
 *
 * `push` and `reset` MUST be stable. Pages wrap their loaders in `useCallback`
 * with `push` in the dependency list and drive them from a `useEffect`; an
 * identity that changed every render would re-fire that effect on every state
 * update, and each fetch causes a state update — an unbounded request loop
 * that trips the API's 60/minute limit within seconds.
 */
export function useExchangeLog(limit = 12) {
  const [exchanges, setExchanges] = useState<BrowserExchange[]>([]);
  const push = useCallback(
    (exchange: BrowserExchange) =>
      setExchanges((current) => [exchange, ...current].slice(0, limit)),
    [limit],
  );
  const reset = useCallback(() => setExchanges([]), []);
  return { exchanges, push, reset };
}
