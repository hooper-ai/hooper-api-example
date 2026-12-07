/**
 * @vitest-environment happy-dom
 *
 * Regression guard for a runaway request loop.
 *
 * Every page follows the same shape: a loader wrapped in `useCallback` with
 * `push` in its dependency list, driven by a `useEffect` keyed on that loader.
 * If `push` gets a new identity on each render, the loader does too, so the
 * effect re-fires after every state update — and each fetch causes a state
 * update. The result is an unbounded request loop that trips the API's
 * 60 requests/minute limit within seconds.
 *
 * This test pins the only thing that prevents it: `push` and `reset` are
 * referentially stable across renders.
 */
import { useCallback, useEffect, useState } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useExchangeLog } from "../components/WirePanel";
import type { BrowserExchange } from "../lib/browser-client";

afterEach(cleanup);

function exchange(n: number): BrowserExchange {
  return {
    method: "GET",
    url: `https://example.test/v1/balance?${n}`,
    path: "/balance",
    requestBody: null,
    requestHeaders: {},
    status: 200,
    responseBody: { n },
    responseHeaders: {},
    durationMs: 1,
    at: n,
  };
}

/** The exact pattern every page uses. */
function Page({ onFetch }: { onFetch: () => void }) {
  const { exchanges, push } = useExchangeLog();
  const [loaded, setLoaded] = useState(0);

  const load = useCallback(async () => {
    onFetch();
    push(exchange(Math.random()));
    setLoaded((n) => n + 1);
  }, [push, onFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <span data-testid="loaded">{loaded}</span>
      <span data-testid="count">{exchanges.length}</span>
    </div>
  );
}

describe("useExchangeLog", () => {
  it("returns a stable push across renders", () => {
    const seen: unknown[] = [];
    function Probe() {
      const { push } = useExchangeLog();
      seen.push(push);
      const [, force] = useState(0);
      useEffect(() => {
        force((n) => n + 1); // one extra render
      }, []);
      return null;
    }
    render(<Probe />);
    expect(seen.length).toBeGreaterThan(1);
    expect(new Set(seen).size).toBe(1);
  });

  it("returns a stable reset across renders", () => {
    const seen: unknown[] = [];
    function Probe() {
      const { reset } = useExchangeLog();
      seen.push(reset);
      const [, force] = useState(0);
      useEffect(() => {
        force((n) => n + 1);
      }, []);
      return null;
    }
    render(<Probe />);
    expect(new Set(seen).size).toBe(1);
  });

  it("does not re-fire the page's load effect on every state update", async () => {
    const onFetch = vi.fn();
    const { getByTestId } = render(<Page onFetch={onFetch} />);

    await waitFor(() => expect(Number(getByTestId("loaded").textContent)).toBeGreaterThan(0));
    // Let any runaway loop have plenty of chances to run.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });

    // One call (React may double-invoke effects in StrictMode; the ceiling
    // that matters is "bounded", not "exactly one").
    expect(onFetch.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("caps the history so a long session cannot grow without bound", () => {
    let api: ReturnType<typeof useExchangeLog> | null = null;
    function Probe() {
      api = useExchangeLog(3);
      return null;
    }
    render(<Probe />);
    act(() => {
      for (let n = 0; n < 10; n++) api!.push(exchange(n));
    });
    expect(api!.exchanges.length).toBe(3);
  });
});
