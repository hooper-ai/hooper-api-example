/**
 * @vitest-environment happy-dom
 *
 * The screens render what the API returns: roster names and your ids on the
 * players, `teams`, a branding failure's `error.param`, the hold quoted from
 * the live balance, and the roster refusals before you submit. `callApi` is
 * routed through fixture mode, so these are the shapes the API sends.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleMock, resetMock } from "../lib/hooper/mock";
import { EXAMPLE_ROSTERS } from "../lib/hooper/rosters";
import type { PublicConfig } from "../lib/env";
import type { ListEnvelope, Session, Shot } from "../lib/hooper/types";
import { GroupsClient } from "../app/groups/GroupsClient";
import { SessionDetailClient } from "../app/sessions/[id]/SessionDetailClient";
import { RostersEditor } from "../app/submit/RostersEditor";
import { SubmitClient } from "../app/submit/SubmitClient";

vi.mock("@/lib/browser-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/browser-client")>();
  return {
    ...actual,
    callApi: async (
      method: string,
      path: string,
      options: { body?: unknown; query?: Record<string, unknown>; idempotencyKey?: string } = {},
    ) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(options.query ?? {})) {
        if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
      }
      const response = handleMock(method, path, query, options.body, options.idempotencyKey);
      const ok = response.status >= 200 && response.status < 300;
      return {
        ok,
        status: response.status,
        data: ok ? response.body : null,
        error: ok ? null : (response.body as { error: unknown }).error,
        exchange: {
          method, url: path, path, requestBody: options.body ?? null, requestHeaders: {},
          status: response.status, responseBody: response.body, responseHeaders: {}, durationMs: 1, at: 0,
        },
      };
    },
  };
});

const T0 = Date.UTC(2026, 9, 9, 12, 0, 0);
const CONFIG: PublicConfig = {
  baseUrl: "https://zeus.hooper.gg", keyEnvironment: null, keyPreview: null, group: null,
  webhookUrl: null, hasWebhookSecret: false, passwordProtected: false, mock: true,
};
const submit = (body: unknown) =>
  (handleMock("POST", "/sessions", new URLSearchParams(), body).body as Session).id;

beforeEach(() => {
  resetMock();
  // Only the clock: the pages' own timers and testing-library's waits stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("/sessions/[id]", () => {
  it("shows the players with your roster names, team names and ids", async () => {
    const id = submit({
      source: { url: "https://cdn.example.com/game.mp4" },
      metadata: { demo_source_seconds: "600" },
      rosters: EXAMPLE_ROSTERS,
    });
    vi.setSystemTime(T0 + 60_000);
    render(<SessionDetailClient sessionId={id} />);

    expect(await screen.findByText("Ana Silva")).toBeTruthy();
    expect(screen.getByText("Bea Costa")).toBeTruthy();
    expect(screen.getByText("player_id=lg-4821")).toBeTruthy();
    expect(screen.getAllByText("Acme Varsity").length).toBeGreaterThan(1); // teams card + team_name
    expect(screen.getByText("team_id=lg-t-07")).toBeTruthy();
    // The cross-game recipe: highlights grouped by your own id.
    expect(screen.getByText("by your player_id: lg-4821 → 1 · lg-7710 → 1")).toBeTruthy();
  });

  it("names the branding image a failure is about", async () => {
    const id = submit({
      source: { url: "https://cdn.example.com/game.mp4" },
      metadata: { demo_fail: "image_unavailable" },
      branding: { cover: { url: "https://cdn.example.com/cover.jpg" } },
    });
    vi.setSystemTime(T0 + 60_000);
    render(<SessionDetailClient sessionId={id} />);

    expect(await screen.findByText("image_unavailable · param: branding.cover")).toBeTruthy();
    expect(screen.getByText(/Fix branding\.cover and resubmit\./)).toBeTruthy();
  });
});

describe("/submit", () => {
  it("quotes the hold from the live balance and sends the new options", async () => {
    render(<SubmitClient config={CONFIG} />);

    // No file yet → the 2-hour estimate at the $7.20/h list price, inside the $15.00 trial.
    expect(await screen.findByText("$14.40")).toBeTruthy();
    expect(screen.getByText("default")).toBeTruthy();
    const body =
      [...document.querySelectorAll("pre")].map((pre) => pre.textContent ?? "").find((t) => t.includes('"source"')) ?? "";
    expect(body).toContain('"jerseys": "auto"');
    // camera_setup is left to the API's default unless you pick one.
    expect(body).not.toContain('"camera_setup"');
    expect(body).not.toContain("duration_seconds");
    // Defaults are left out, so the API's own defaults apply.
    expect(body).not.toContain('"fps"');
    expect(body).not.toContain('"model"');
    expect(body).not.toContain('"region"');
  });

  it("previews the server's roster refusals", () => {
    const pretty = (value: unknown) => JSON.stringify(value);
    const { rerender } = render(
      <RostersEditor
        state={{ enabled: true, text: pretty({ recording: { players: [{ jersey: "7" }, { jersey: "07" }] } }) }}
        onState={() => {}}
        options={{}}
      />,
    );
    expect(screen.getByText(/param: rosters\.recording\.players/)).toBeTruthy();

    // JSON that parses but isn't an object must render a refusal, not crash the page.
    rerender(<RostersEditor state={{ enabled: true, text: "[]" }} onState={() => {}} options={{}} />);
    expect(screen.getByText(/param: rosters\)/)).toBeTruthy();
    rerender(<RostersEditor state={{ enabled: true, text: "null" }} onState={() => {}} options={{}} />);
    expect(screen.getAllByText(/no roster/).length).toBe(2);

    rerender(
      <RostersEditor state={{ enabled: true, text: pretty(EXAMPLE_ROSTERS) }} onState={() => {}} options={{ jerseys: "disabled" }} />,
    );
    expect(screen.getByText(/param: options\.jerseys/)).toBeTruthy();

    rerender(
      <RostersEditor state={{ enabled: true, text: pretty(EXAMPLE_ROSTERS) }} onState={() => {}} options={{ jerseys: "enabled" }} />,
    );
    expect(screen.getByText("Acme Varsity")).toBeTruthy();
    expect(screen.getByText("3 players to match by number")).toBeTruthy();
  });
});

describe("/sessions/[id] shots", () => {
  const shotsOf = (id: string) =>
    (handleMock("GET", `/sessions/${id}/shots`, new URLSearchParams(), undefined).body as ListEnvelope<Shot>).data;

  it("flips a made shot to a miss with a correction, and the totals follow", async () => {
    const id = submit({ source: { url: "https://cdn.example.com/game.mp4" }, metadata: { demo_source_seconds: "600" } });
    vi.setSystemTime(T0 + 60_000);
    const made = shotsOf(id).find((shot) => shot.made && !shot.is_free_throw)!;
    const before = (handleMock("GET", `/sessions/${id}`, new URLSearchParams(), undefined).body as Session).totals!.points;

    render(<SessionDetailClient sessionId={id} />);
    // One "→ miss" per made shot, in table order.
    const flips = await screen.findAllByText("→ miss");
    const madeRows = shotsOf(id).filter((shot) => shot.made);
    fireEvent.click(flips[madeRows.findIndex((shot) => shot.id === made.id)]);

    await waitFor(() => expect(shotsOf(id).find((shot) => shot.id === made.id)!.made).toBe(false));
    const after = (handleMock("GET", `/sessions/${id}`, new URLSearchParams(), undefined).body as Session).totals!.points;
    expect(after).toBe(before - made.points!);
  });

  it("offers Delete session only once the session is finished", async () => {
    const id = submit({ source: { url: "https://cdn.example.com/game.mp4" }, metadata: { demo_source_seconds: "600" } });
    render(<SessionDetailClient sessionId={id} />);
    await screen.findByText("Lifecycle");
    expect(screen.queryByText("Delete session")).toBeNull();
    cleanup();

    vi.setSystemTime(T0 + 60_000);
    render(<SessionDetailClient sessionId={id} />);
    expect(await screen.findByText("Delete session")).toBeTruthy();
  });
});

describe("/groups", () => {
  it("lists your groups and the teams you can link, and links one", async () => {
    render(<GroupsClient />);
    expect(await screen.findByText("League All-Stars")).toBeTruthy();
    expect(screen.getByText("Acme JV")).toBeTruthy();

    fireEvent.click(screen.getByText("Link"));
    await waitFor(() => expect(screen.queryByText("Nothing to link", { exact: false })).toBeTruthy());
  });

  it("creates a group once, however often the same key is retried", async () => {
    render(<GroupsClient />);
    await screen.findByText("League All-Stars");
    fireEvent.click(screen.getByText("Create"));
    await screen.findByText("Acme Varsity");
    fireEvent.click(screen.getByText("Retry with the same key"));
    await waitFor(() => expect(screen.getAllByText("Acme Varsity").length).toBe(1));
  });
});
