"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { PublicConfig } from "@/lib/env";
import { callApi } from "@/lib/browser-client";
import {
  estimatedSecondsFor,
  formatCents,
  formatDuration,
  multipliersFrom,
  quoteHold,
  rateFor,
  type HoldSource,
} from "@/lib/hooper/cost";
import { buildSource } from "@/lib/hooper/source";
import {
  BITRATES,
  CAMERA_SETUPS,
  JERSEYS,
  MODELS,
  SESSION_MODES,
  SESSION_TYPES,
  type Balance,
  type Bitrate,
  type CameraSetupOption,
  type CreateSessionBody,
  type Fps,
  type Group,
  type JerseysOption,
  type ListEnvelope,
  type Model,
  type Pricing,
  type SessionModeOption,
  type SessionOptions,
  type SessionTypeOption,
  type Session,
} from "@/lib/hooper/types";
import { WirePanel, useExchangeLog } from "@/components/WirePanel";
import { Badge, Button, Card, Field, inputClass } from "@/components/ui";
import { CodeBlock } from "@/components/CodeBlock";
import { UploadSource, type UploadState } from "./UploadSource";
import { UrlSource, type UrlState } from "./UrlSource";
import { PartsSource, buildParts, type PartRow, type UploadRecord } from "./PartsSource";
import { INITIAL_ROSTERS, RostersEditor, parseRosters, type RostersState } from "./RostersEditor";
import { BrandingSource, INITIAL_BRANDING, buildBranding, type BrandingState } from "./BrandingSource";

type Tab = "upload" | "url" | "parts";

const TABS: { value: Tab; label: string }[] = [
  { value: "upload", label: "Upload a file" },
  { value: "url", label: "URL or Veo link" },
  { value: "parts", label: "Several videos" },
];

const JERSEYS_HINT: Record<JerseysOption, string> = {
  auto: "Hooper looks at a few frames and decides whether players wear numbered uniforms.",
  enabled: "Always read numbers. Recommended with rosters.",
  disabled: "Never read numbers; players are told apart by how they look. Can't go with rosters.",
};

const MODEL_HINT: Record<Model, string> = {
  flash: "Shots, makes and misses, points, assists and rebounds.",
  pro: "Adds offensive/defensive rebounds, steals, blocks, turnovers and dead time, at the pro rate.",
};

function Select<T extends string | number>({
  value,
  values,
  onChange,
  blank,
}: {
  value: T | "";
  values: readonly T[];
  onChange: (value: T | "") => void;
  /** A first option that leaves the field out of the request. */
  blank?: string;
}) {
  return (
    <select
      value={String(value)}
      onChange={(event) => {
        const raw = event.target.value;
        const match = values.find((v) => String(v) === raw);
        onChange(match ?? "");
      }}
      className={inputClass}
    >
      {blank ? <option value="">{blank}</option> : null}
      {values.map((v) => (
        <option key={String(v)} value={String(v)}>
          {String(v)}
        </option>
      ))}
    </select>
  );
}

export function SubmitClient({ config }: { config: PublicConfig }) {
  const { exchanges, push } = useExchangeLog();
  const [tab, setTab] = useState<Tab>("upload");

  const [upload, setUpload] = useState<UploadState>({ uploadId: null, sizeBytes: null, complete: false });
  const [uploads, setUploads] = useState<UploadRecord[]>([]);
  const [url, setUrl] = useState<UrlState>({ url: "", declared: "" });
  const [parts, setParts] = useState<PartRow[]>([]);

  const [metadata, setMetadata] = useState('{\n  "external_match_id": "abc-123"\n}');
  const [sessionType, setSessionType] = useState<SessionTypeOption>("5v5");
  const [sessionMode, setSessionMode] = useState<SessionModeOption>("game");
  const [jerseys, setJerseys] = useState<JerseysOption>("auto");
  const [cameraSetup, setCameraSetup] = useState<CameraSetupOption | "">("");
  const [model, setModel] = useState<Model>("flash");
  const [fps, setFps] = useState<Fps>(30);
  const [bitrate, setBitrate] = useState<Bitrate | "">("");
  const [region, setRegion] = useState<"us" | "">("");
  const [group, setGroup] = useState(config.group ?? "");
  const [groups, setGroups] = useState<Group[]>([]);
  const [rosters, setRosters] = useState<RostersState>(INITIAL_ROSTERS);
  const [branding, setBranding] = useState<BrandingState>(INITIAL_BRANDING);

  const [balance, setBalance] = useState<Balance | null>(null);
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [useIdempotency, setUseIdempotency] = useState(true);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadBalance = useCallback(async () => {
    const result = await callApi<Balance>("GET", "/balance");
    push(result.exchange);
    if (result.ok && result.data) setBalance(result.data);
  }, [push]);

  useEffect(() => {
    void loadBalance();
    void (async () => {
      const [price, linked] = await Promise.all([
        callApi<Pricing>("GET", "/pricing"),
        callApi<ListEnvelope<Group>>("GET", "/groups", { query: { linked: "true", limit: 100 } }),
      ]);
      push(price.exchange);
      push(linked.exchange);
      if (price.ok && price.data) setPricing(price.data);
      if (linked.ok && linked.data) setGroups(linked.data.data);
    })();
  }, [loadBalance, push]);

  // Every finished upload on this page can become a part.
  const recordUpload = useCallback((next: UploadState) => {
    setUpload(next);
    if (next.complete && next.uploadId && next.sizeBytes) {
      const record: UploadRecord = {
        id: next.uploadId,
        sizeBytes: next.sizeBytes,
        statedSeconds: next.statedSeconds ?? null,
        fileName: next.fileName,
      };
      setUploads((current) => (current.some((u) => u.id === record.id) ? current : [...current, record]));
    }
  }, []);

  const metadataParsed = useMemo(() => {
    if (!metadata.trim()) return { ok: true as const, value: undefined };
    try {
      const parsed = JSON.parse(metadata) as Record<string, string>;
      if (Object.keys(parsed).length > 20) {
        return { ok: false as const, message: "metadata may hold at most 20 keys" };
      }
      for (const [key, value] of Object.entries(parsed)) {
        if (key.length > 40) return { ok: false as const, message: `key "${key}" exceeds 40 chars` };
        if (String(value).length > 500) {
          return { ok: false as const, message: `value for "${key}" exceeds 500 chars` };
        }
      }
      return { ok: true as const, value: parsed };
    } catch {
      return { ok: false as const, message: "metadata is not valid JSON" };
    }
  }, [metadata]);

  const rostersParsed = useMemo(() => parseRosters(rosters), [rosters]);

  const options = useMemo<Partial<SessionOptions>>(() => {
    const value: Partial<SessionOptions> = { session_type: sessionType, session_mode: sessionMode, jerseys };
    if (cameraSetup) value.camera_setup = cameraSetup;
    if (model !== "flash") value.model = model;
    return value;
  }, [sessionType, sessionMode, cameraSetup, jerseys, model]);

  // The refusals only `parts` can get from these fields, previewed.
  const processingProblem =
    tab === "parts" && fps === 60
      ? { param: "fps", message: "fps 60 needs one video: highlights render from your original" }
      : tab === "parts" && bitrate === "original"
        ? { param: "bitrate", message: 'bitrate "original" needs one video; leave it out with parts' }
        : null;

  // What the API will hold, computed with its own integer-cents math.
  const estimate = useMemo(() => {
    const sources: HoldSource[] =
      tab === "upload"
        ? [{ kind: "upload", sizeBytes: upload.sizeBytes, statedSeconds: upload.statedSeconds }]
        : tab === "url"
          ? [{ kind: "link" }]
          : parts.map((row): HoldSource => {
              if (row.kind === "url") return { kind: "link" };
              const record = uploads.find((u) => u.id === row.uploadId);
              return { kind: "upload", sizeBytes: record?.sizeBytes ?? null, statedSeconds: record?.statedSeconds };
            });
    const estimated = estimatedSecondsFor(sources);
    if (!balance) return { estimated, quote: null, rate: null, regionFee: 0 };
    const regionFee = region === "us" ? (pricing?.regions.find((r) => r.region === "us")?.fee_cents_per_hour ?? 0) : 0;
    const rate = rateFor({
      baseCentsPerHour: model === "pro" ? balance.pro_rate_cents_per_hour : balance.rate_cents_per_hour,
      fps,
      regionFeeCentsPerHour: regionFee,
      multipliers: multipliersFrom(pricing),
    });
    const quote = quoteHold({ estimatedSeconds: estimated.seconds, rateCentsPerHour: rate, availableCents: balance.available_cents });
    return { estimated, quote, rate, regionFee };
  }, [tab, upload.sizeBytes, upload.statedSeconds, parts, uploads, balance, pricing, model, fps, region]);

  const body = useMemo<CreateSessionBody>(() => {
    const source =
      tab === "upload"
        ? buildSource({ declared: "upload", uploadId: upload.uploadId ?? "" })
        : tab === "url"
          ? buildSource({ declared: url.declared || undefined, url: url.url })
          : { type: "parts" as const, parts: buildParts(parts) };
    const payload: CreateSessionBody = { source, options };
    if (group) payload.group = group;
    if (metadataParsed.ok && metadataParsed.value) payload.metadata = metadataParsed.value;
    if (fps !== 30) payload.fps = fps;
    if (bitrate) payload.bitrate = bitrate;
    if (region) payload.region = region;
    const brandingBody = buildBranding(branding);
    if (brandingBody) payload.branding = brandingBody;
    if (rostersParsed.ok && rostersParsed.value !== undefined) payload.rosters = rostersParsed.value;
    return payload;
  }, [tab, upload.uploadId, url, parts, options, group, metadataParsed, fps, bitrate, region, branding, rostersParsed]);

  async function submit(submitOptions: { reuseKey?: boolean; mutate?: boolean } = {}) {
    setSubmitting(true);
    setError(null);

    const idempotencyKey = useIdempotency
      ? submitOptions.reuseKey && lastKey
        ? lastKey
        : crypto.randomUUID()
      : undefined;
    if (idempotencyKey) setLastKey(idempotencyKey);

    const payload: CreateSessionBody = submitOptions.mutate
      ? { ...body, metadata: { ...(body.metadata ?? {}), mutated: String(Date.now()) } }
      : body;

    const result = await callApi<Session>("POST", "/sessions", { body: payload, idempotencyKey });
    push(result.exchange);

    if (result.ok && result.data) {
      setSession(result.data);
    } else if (result.error) {
      const e = result.error;
      const extra =
        e.needed_cents !== undefined
          ? ` — needs ${formatCents(e.needed_cents)}, ${formatCents(e.available_cents ?? 0)} available${
              e.held_cents ? `, ${formatCents(e.held_cents)} reserved for videos in progress` : ""
            }`
          : e.param
            ? ` (param: ${e.param})`
            : "";
      setError(`${result.status} ${e.code}: ${e.message}${extra}`);
    }
    setSubmitting(false);
    void loadBalance();
  }

  const sourceReady =
    tab === "upload" ? Boolean(upload.uploadId) : tab === "url" ? url.url.trim().length > 0 : parts.length > 0;
  const bodyReady = metadataParsed.ok && rostersParsed.ok;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-ink">Start a job</h1>
        <p className="mt-1 max-w-2xl text-sm text-ink-soft">
          <code className="font-mono text-xs">POST /v1/sessions</code> is the only call that starts
          processing, and the only one that holds credit. Upload your own file, pass a URL you
          already host or a Veo link, or send one game recorded as several videos. You never send
          the video&apos;s length: Hooper measures it.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
        <div className="space-y-4">
          <Card
            title="Source"
            actions={
              <div className="flex gap-1">
                {TABS.map(({ value, label }) => (
                  <button
                    key={value}
                    onClick={() => setTab(value)}
                    className={`rounded px-2 py-1 text-xs ${
                      tab === value ? "bg-brand-soft font-medium text-brand-ink" : "text-ink-faint hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          >
            {tab === "upload" ? (
              <UploadSource state={upload} onState={recordUpload} onExchange={push} />
            ) : tab === "url" ? (
              <UrlSource state={url} onState={setUrl} />
            ) : (
              <PartsSource rows={parts} onRows={setParts} uploads={uploads} />
            )}
          </Card>

          <Card
            title="Analysis and highlights"
            subtitle="Which model runs, and how highlights are encoded. Both change the price; the hold on the right follows."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="options.model" hint={MODEL_HINT[model]}>
                <Select value={model} values={MODELS} onChange={(v) => setModel((v || "flash") as Model)} />
              </Field>
              <Field label="fps" hint="60 costs 1.25× and needs a source of at least 50 fps. A source above 1080p costs 1.5× either way.">
                <Select value={fps} values={[30, 60] as const} onChange={(v) => setFps((v || 30) as Fps)} />
              </Field>
              <Field label="bitrate" hint="original (the default) cuts highlights at your video's own bitrate. Same price either way.">
                <Select value={bitrate} values={BITRATES} onChange={(v) => setBitrate(v as Bitrate | "")} blank="(omit — original)" />
              </Field>
              <Field label="region" hint="us keeps the GPU analysis in US data centers, for a fee per hour of video.">
                <Select value={region} values={["us"] as const} onChange={(v) => setRegion(v as "us" | "")} blank="(omit — no fee)" />
              </Field>
            </div>
            {processingProblem ? (
              <p className="mt-3 rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">
                400 parameter_invalid · {processingProblem.message} (param: {processingProblem.param})
              </p>
            ) : null}
          </Card>

          <Card
            title="Recording options and metadata"
            subtitle="All optional. Values are case-sensitive; anything else is a 400 naming the field."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="options.session_type">
                <Select value={sessionType} values={SESSION_TYPES} onChange={(v) => setSessionType((v || "5v5") as SessionTypeOption)} />
              </Field>
              <Field label="options.session_mode" hint="game splits two teams; practice doesn't; shootaround is a workout.">
                <Select value={sessionMode} values={SESSION_MODES} onChange={(v) => setSessionMode((v || "game") as SessionModeOption)} />
              </Field>
              <Field
                label="options.camera_setup"
                hint="stationary (the default) looks for the hoop in the upper middle only; a wide gym camera needs panning. Several videos default to panning."
              >
                <Select value={cameraSetup} values={CAMERA_SETUPS} onChange={(v) => setCameraSetup(v as CameraSetupOption | "")} blank="(omit — default)" />
              </Field>
              <Field label="options.jerseys" hint={JERSEYS_HINT[jerseys]}>
                <Select value={jerseys} values={JERSEYS} onChange={(v) => setJerseys((v || "auto") as JerseysOption)} />
              </Field>
              <Field label="group" hint="One of your organization's groups. Omit it and the session lands in your organization's own group.">
                <select value={group} onChange={(event) => setGroup(event.target.value)} className={inputClass}>
                  <option value="">(omit — your organization&apos;s group)</option>
                  {groups
                    .filter((g) => !g.default)
                    .map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.id} · {g.name}
                      </option>
                    ))}
                  {group && !groups.some((g) => g.id === group) ? <option value={group}>{group}</option> : null}
                </select>
              </Field>
            </div>

            <div className="mt-4">
              <Field
                label="metadata"
                hint="≤20 keys, keys ≤40 chars, values ≤500. Echoed on the session and inside every webhook event: put your own game id here."
              >
                <textarea
                  value={metadata}
                  onChange={(event) => setMetadata(event.target.value)}
                  rows={4}
                  className={`${inputClass} resize-y`}
                />
              </Field>
              {!metadataParsed.ok ? (
                <p className="mt-1 font-mono text-[11px] text-bad">{metadataParsed.message}</p>
              ) : null}
            </div>
          </Card>

          <Card title="Rosters" subtitle="Your players, matched by jersey number to the players Hooper detects">
            <RostersEditor state={rosters} onState={setRosters} options={options} />
          </Card>

          <Card title="Branding" subtitle="Your opening cover and corner logo on the processed video">
            <BrandingSource state={branding} onState={setBranding} onExchange={push} />
          </Card>
        </div>

        <div className="space-y-4">
          <Card
            title="What Hooper will reserve"
            subtitle="A hold at submit, resized to the measured length before processing"
            actions={
              <Button variant="secondary" onClick={() => void loadBalance()}>
                Refresh
              </Button>
            }
          >
            {!balance ? (
              <p className="text-xs text-ink-faint">Reading your balance…</p>
            ) : estimate.quote?.ok ? (
              <>
                <div className="flex items-baseline gap-3">
                  <span className="text-2xl font-semibold text-ink">{formatCents(estimate.quote.cents)}</span>
                  <Badge tone={estimate.quote.capped ? "warn" : "info"}>
                    {estimate.quote.capped ? "capped at balance" : estimate.estimated.basis}
                  </Badge>
                </div>
                <p className="mt-2 text-xs text-ink-soft">
                  Holds {formatDuration(estimate.quote.seconds)} at {formatCents(estimate.rate)}/hour
                  {" "}({model}, 1080p, {fps} fps{estimate.regionFee ? `, incl. ${formatCents(estimate.regionFee)}/h region fee` : ""}).{" "}
                  {estimate.quote.capped
                    ? `The estimate was ${formatDuration(estimate.estimated.seconds)}, but a hold never exceeds your ${formatCents(balance.available_cents)} available.`
                    : estimate.estimated.basis === "upload"
                      ? "Each upload is held at the length its file states (or its size at 4 Mbps when that can't be read)."
                      : estimate.estimated.basis === "mixed"
                        ? "Uploads at their stated length, plus 2 hours once for the links among the parts."
                        : tab === "upload"
                          ? "No file yet, so this is the 2-hour estimate."
                          : "URL and Veo sources hold 2 hours: their size isn't Hooper's to trust."}
                </p>
              </>
            ) : estimate.quote ? (
              <p className="rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">
                402 insufficient_credits — {formatCents(balance.available_cents)} available
                {balance.held_cents
                  ? `, ${formatCents(balance.held_cents)} reserved for videos in progress; it frees up as they're measured`
                  : ". Add credit, then submit"}
              </p>
            ) : null}
            <p className="mt-2 text-xs text-ink-faint">
              This is a hold, not a charge. Before processing, Hooper measures the video and resizes
              the hold to its real cost, re-pricing a source above 1080p at the 2K rate; if your
              credit can&apos;t cover that, the session fails with{" "}
              <code className="font-mono">insufficient_credits</code> and nothing is charged. A
              finished job settles at the measured length; a failed one is voided.
            </p>
          </Card>

          <Card title="Request body" subtitle="Exactly what goes on the wire — copy it">
            <CodeBlock text={JSON.stringify(body, null, 2)} maxHeightClass="max-h-96" />
          </Card>

          <Card title="Submit">
            <label className="flex items-center gap-2 text-xs text-ink-soft">
              <input
                type="checkbox"
                checked={useIdempotency}
                onChange={(event) => setUseIdempotency(event.target.checked)}
              />
              Send an <code className="font-mono">Idempotency-Key</code>
            </label>
            <p className="mt-1.5 text-[11px] text-ink-faint">
              Send one on every submit — your own game id works well. If the connection drops before
              you see the response, retry with the same key: Hooper returns the original session
              instead of starting, and holding credit for, a second job.
            </p>

            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={() => void submit()} disabled={!sourceReady || !bodyReady || submitting}>
                {submitting ? "Submitting…" : "Submit"}
              </Button>
              <Button
                variant="secondary"
                onClick={() => void submit({ reuseKey: true })}
                disabled={!lastKey || submitting}
                title="What a retry after a timeout looks like: the original session comes back, nothing new is created"
              >
                Replay same key
              </Button>
              <Button
                variant="secondary"
                onClick={() => void submit({ reuseKey: true, mutate: true })}
                disabled={!lastKey || submitting}
                title="Reusing a key for a different request is refused: 400 idempotency_key_reused"
              >
                Replay, changed body
              </Button>
            </div>

            {tab === "upload" && upload.uploadId && !upload.complete ? (
              <p className="mt-3 rounded bg-warn-soft p-2 text-[11px] text-warn">
                The upload has not finished. Submit now and you get{" "}
                <code className="font-mono">409 upload_incomplete</code>: wait for the PUT to
                complete before calling <code className="font-mono">/v1/sessions</code>.
              </p>
            ) : null}

            {error ? (
              <p className="mt-3 rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">{error}</p>
            ) : null}

            {session ? (
              <div className="mt-3 rounded bg-ok-soft p-3">
                <p className="text-xs text-ok">
                  Created{" "}
                  <Link href={`/sessions/${session.id}`} className="font-mono underline">
                    {session.id}
                  </Link>{" "}
                  — status {session.status}, hold {formatCents(session.cost_cents)} · {session.fps} fps ·{" "}
                  {session.bitrate}
                  {session.region ? ` · region ${session.region}` : ""} · {session.teams.recording.name} vs{" "}
                  {session.teams.opponent.name}
                  {session.branding.cover || session.branding.logo
                    ? ` · branding: ${[session.branding.cover && "cover", session.branding.logo && "logo"]
                        .filter(Boolean)
                        .join(" + ")}`
                    : ""}
                </p>
              </div>
            ) : null}
          </Card>
        </div>
      </div>

      <WirePanel exchanges={exchanges} title="Wire — every call this page made" />
    </div>
  );
}
