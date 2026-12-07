"use client";

import { useCallback, useEffect, useState } from "react";
import { callApi } from "@/lib/browser-client";
import {
  GROUP_LEVELS,
  GROUP_PRIVACY,
  GROUP_TYPES,
  type CreateGroupBody,
  type Group,
  type GroupFields,
  type ListEnvelope,
} from "@/lib/hooper/types";
import { WirePanel, useExchangeLog } from "@/components/WirePanel";
import { Badge, Button, Card, Empty, Field, inputClass } from "@/components/ui";

function parseMetadata(text: string): { ok: true; value?: Record<string, string> } | { ok: false; message: string } {
  if (!text.trim()) return { ok: true };
  try {
    const value = JSON.parse(text) as Record<string, string>;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { ok: false, message: "metadata must be a JSON object" };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, message: "metadata is not valid JSON" };
  }
}

function GroupRow({
  group,
  busy,
  onAction,
}: {
  group: Group;
  busy: boolean;
  onAction: (method: "POST" | "DELETE", path: string, body?: GroupFields) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [privacy, setPrivacy] = useState<Group["privacy"]>(group.privacy);
  const [metadata, setMetadata] = useState('{\n  "season": "2026"\n}');
  const parsed = parseMetadata(metadata);

  return (
    <li className="rounded border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-ink">{group.name}</span>
        <span className="font-mono text-[11px] text-ink-faint">{group.id}</span>
        {group.default ? <Badge tone="brand">default</Badge> : null}
        <Badge>{group.type}</Badge>
        <Badge>{group.privacy}</Badge>
        {group.level ? <Badge>{group.level}</Badge> : null}
        {!group.linked ? <Badge tone="info">linkable</Badge> : null}
      </div>
      <p className="mt-1 font-mono text-[11px] text-ink-faint">
        {[group.city, group.state, group.country].filter(Boolean).join(", ") || "—"} · metadata{" "}
        {Object.keys(group.metadata).length
          ? Object.entries(group.metadata)
              .map(([k, v]) => `${k}=${v}`)
              .join(" ")
          : "{}"}
      </p>

      <div className="mt-2 flex flex-wrap gap-2">
        {group.linked ? (
          <>
            <Button variant="secondary" onClick={() => setEditing(!editing)} disabled={busy}>
              {editing ? "Close" : "Update"}
            </Button>
            <Button
              variant="secondary"
              onClick={() => void onAction("POST", `/groups/${group.id}/unlink`)}
              disabled={busy}
              title="Stops new sessions to this group; nothing else changes"
            >
              Unlink
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (window.confirm(`Delete ${group.name} from the Hooper app for everyone in it?`)) {
                  void onAction("DELETE", `/groups/${group.id}`);
                }
              }}
              disabled={busy}
            >
              Delete
            </Button>
          </>
        ) : (
          <Button onClick={() => void onAction("POST", `/groups/${group.id}/link`)} disabled={busy}>
            Link
          </Button>
        )}
      </div>

      {editing ? (
        <div className="mt-3 grid gap-3 rounded border border-line bg-surface-sunken p-3 sm:grid-cols-2">
          <Field label="privacy">
            <select
              value={privacy}
              onChange={(event) => setPrivacy(event.target.value as Group["privacy"])}
              className={inputClass}
            >
              {GROUP_PRIVACY.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Field>
          <Field label="metadata" hint={'Merged per key. A key set to "" is removed.'}>
            <textarea value={metadata} onChange={(e) => setMetadata(e.target.value)} rows={3} className={inputClass} />
          </Field>
          <div className="sm:col-span-2">
            <Button
              onClick={async () => {
                if (!parsed.ok) return;
                const body: GroupFields = { privacy };
                if (parsed.value) body.metadata = parsed.value;
                if (await onAction("POST", `/groups/${group.id}`, body)) setEditing(false);
              }}
              disabled={busy || !parsed.ok}
            >
              Send the update
            </Button>
            {!parsed.ok ? <span className="ml-2 font-mono text-[11px] text-bad">{parsed.message}</span> : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Groups are the teams and pickup groups of the Hooper app. A session sent
 * to one shows up there for everyone in it. Create them through the API, or
 * link ones your account's owner already has.
 */
export function GroupsClient() {
  const { exchanges, push } = useExchangeLog();
  const [linked, setLinked] = useState<Group[]>([]);
  const [linkable, setLinkable] = useState<Group[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("Acme Varsity");
  const [type, setType] = useState<Group["type"]>("team");
  const [level, setLevel] = useState<NonNullable<Group["level"]> | "">("high-school");
  const [metadata, setMetadata] = useState('{\n  "team_id": "lg-t-12"\n}');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const parsed = parseMetadata(metadata);

  const load = useCallback(async () => {
    const [yours, others] = await Promise.all([
      callApi<ListEnvelope<Group>>("GET", "/groups", { query: { linked: "true", limit: 100 } }),
      callApi<ListEnvelope<Group>>("GET", "/groups", { query: { linked: "false", limit: 100 } }),
    ]);
    push(yours.exchange);
    push(others.exchange);
    if (yours.ok && yours.data) setLinked(yours.data.data);
    if (others.ok && others.data) setLinkable(others.data.data);
    if (yours.error) setError(`${yours.status} ${yours.error.code}: ${yours.error.message}`);
  }, [push]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (method: "POST" | "DELETE", path: string, body?: unknown, key?: string): Promise<boolean> => {
      setBusy(true);
      setError(null);
      const result = await callApi(method, path, { body, idempotencyKey: key });
      push(result.exchange);
      if (!result.ok && result.error) {
        setError(
          `${result.status} ${result.error.code}: ${result.error.message}${result.error.param ? ` (param: ${result.error.param})` : ""}`,
        );
      }
      await load();
      setBusy(false);
      return result.ok;
    },
    [load, push],
  );

  async function create(newKey: boolean) {
    if (!parsed.ok) return;
    const body: CreateGroupBody = { name, type };
    if (level) body.level = level;
    if (parsed.value) body.metadata = parsed.value;
    const key = newKey ? crypto.randomUUID() : idempotencyKey;
    setIdempotencyKey(key);
    await act("POST", "/groups", body, key);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-ink">Groups</h1>
        <p className="mt-1 max-w-2xl text-sm text-ink-soft">
          A group is a team or a pickup group in the Hooper app. Send a session to one with{" "}
          <code className="font-mono text-xs">group</code> and it shows up there for everyone in
          it. Sessions without a <code className="font-mono text-xs">group</code> land in your
          organization&apos;s own private group.
        </p>
      </div>

      {error ? <p className="rounded bg-bad-soft p-3 font-mono text-xs text-bad">{error}</p> : null}

      <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
        <Card title="Create a group" subtitle="POST /v1/groups — with an Idempotency-Key, a retried create returns the same group">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="name">
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
            </Field>
            <Field label="type" hint="Can't be changed later.">
              <select value={type} onChange={(e) => setType(e.target.value as Group["type"])} className={inputClass}>
                {GROUP_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="level">
              <select
                value={level}
                onChange={(e) => setLevel(e.target.value as NonNullable<Group["level"]> | "")}
                className={inputClass}
              >
                <option value="">(omit)</option>
                {GROUP_LEVELS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="metadata" hint="Your own ids, as on a session.">
              <textarea value={metadata} onChange={(e) => setMetadata(e.target.value)} rows={3} className={inputClass} />
            </Field>
          </div>
          <p className="mt-3 font-mono text-[11px] text-ink-faint">Idempotency-Key: {idempotencyKey}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button onClick={() => void create(true)} disabled={busy || !name.trim() || !parsed.ok}>
              Create
            </Button>
            <Button
              variant="secondary"
              onClick={() => void create(false)}
              disabled={busy || !parsed.ok}
              title="A retry after a lost response: the same group comes back with Idempotent-Replayed: true"
            >
              Retry with the same key
            </Button>
          </div>
        </Card>

        <Card
          title="Your organization's groups"
          subtitle="GET /v1/groups?linked=true — where your sessions can go"
          actions={
            <Button variant="secondary" onClick={() => void load()}>
              Refresh
            </Button>
          }
        >
          {linked.length === 0 ? (
            <Empty>No groups yet.</Empty>
          ) : (
            <ul className="space-y-2">
              {linked.map((g) => (
                <GroupRow key={g.id} group={g} busy={busy} onAction={(m, p, b) => act(m, p, b)} />
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card
        title="Teams you can link"
        subtitle="GET /v1/groups?linked=false — teams your account's owner already has in the Hooper app"
      >
        {linkable.length === 0 ? (
          <Empty>Nothing to link: every team your account&apos;s owner has is already linked.</Empty>
        ) : (
          <ul className="space-y-2">
            {linkable.map((g) => (
              <GroupRow key={g.id} group={g} busy={busy} onAction={(m, p, b) => act(m, p, b)} />
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-ink-faint">
          Your organization&apos;s own group can&apos;t be changed, unlinked or deleted (
          <code className="font-mono">409 group_is_default</code>), and only groups your account&apos;s
          owner owns can be changed (<code className="font-mono">403 group_not_owned</code>).
          Deleting removes the group from the Hooper app for everyone; unlinking only stops new
          sessions.
        </p>
      </Card>

      <WirePanel exchanges={exchanges} />
    </div>
  );
}
