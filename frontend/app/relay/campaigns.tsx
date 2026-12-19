"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  ApiError,
  action,
  apiPath,
  bucketNames,
  campaignStates,
  data,
  isCampaign,
  isId,
  isObject,
  isProblem,
  isProgress,
  isTemplate,
  messageOf,
  readTags,
  parseVariables,
  readData,
  route,
  sessionExpiredEvent,
} from "./api";
import type { Campaign, Profile, Progress } from "./api";
import {
  Alert,
  Badge,
  CampaignBadge,
  Confirm,
  Dialog,
  Empty,
  Field,
  Heading,
  Pager,
  Panel,
  Search,
  Skeleton,
  Stat,
  Table,
  TagField,
  filterText,
  formatNumber,
  formatTime,
  useMutation,
  usePage,
  useRecord,
} from "./ui";

export function Dashboard({
  profile,
  openCampaign,
  openCampaigns,
}: {
  profile: Profile;
  openCampaign: (id: string) => void;
  openCampaigns: () => void;
}) {
  const recent = usePage("/campaigns?limit=50", isCampaign);
  const rows = recent.value?.data ?? [];
  const latest = [...rows]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6);
  return (
    <>
      <Heading
        title="Dashboard"
        description={`Campaign activity for ${profile.organisation.name}.`}
        action={
          <button className="button primary" onClick={openCampaigns}>
            View campaigns
          </button>
        }
      />
      {recent.loading ? (
        <Skeleton rows={3} />
      ) : (
        recent.value && (
          <div className="stats-grid">
            <Stat
              label="Recent campaigns"
              value={rows.length}
              detail="Up to 50 most recent"
            />
            <Stat
              label="Running"
              value={rows.filter((row) => row.status === "Running").length}
              detail="Among recent campaigns"
            />
            <Stat
              label="Completed"
              value={rows.filter((row) => row.status === "Completed").length}
              detail="Among recent campaigns"
            />
            <Stat
              label="Plan send limit"
              value={`${profile.organisation.messagesPerSecond}/s`}
              detail={
                profile.organisation.plan === "growth"
                  ? "Growth plan"
                  : "Starter plan"
              }
            />
          </div>
        )
      )}
      <Panel
        title="Recent activity"
        detail="Latest changes among your recent campaigns."
        action={
          <button className="button small" onClick={recent.refresh}>
            Refresh
          </button>
        }
      >
        <Alert retry={recent.refresh}>{recent.error}</Alert>
        {recent.loading ? (
          <Skeleton />
        ) : latest.length ? (
          <ol className="activity">
            {latest.map((row) => (
              <li key={row.id}>
                <div>
                  <button
                    className="text-button"
                    onClick={() => openCampaign(row.id)}
                  >
                    {row.name}
                  </button>
                  <small>Updated {formatTime(row.updatedAt)}</small>
                </div>
                <CampaignBadge status={row.status} />
              </li>
            ))}
          </ol>
        ) : (
          !recent.error && <Empty>No campaign activity yet.</Empty>
        )}
      </Panel>
    </>
  );
}

export function Campaigns({
  admin,
  openCampaign,
}: {
  admin: boolean;
  openCampaign: (id: string) => void;
}) {
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [create, setCreate] = useState(false);
  const campaigns = usePage(
    `/campaigns?limit=25${status ? `&status=${status}` : ""}`,
    isCampaign,
  );
  const rows =
    campaigns.value?.data.filter((row) =>
      filterText(search, row.name, ...row.tags),
    ) ?? [];
  return (
    <>
      <Heading
        title="Campaigns"
        description={
          admin
            ? "Create, schedule, and monitor notification campaigns."
            : "Create draft campaigns and follow delivery progress."
        }
        action={
          <button className="button primary" onClick={() => setCreate(true)}>
            New campaign
          </button>
        }
      />
      <Panel title="All campaigns">
        <div className="toolbar">
          <Search value={search} onChange={setSearch} />
          <label className="inline-field">
            Status{" "}
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">All statuses</option>
              {campaignStates.map((state) => (
                <option key={state}>{state}</option>
              ))}
            </select>
          </label>
        </div>
        <Alert retry={campaigns.refresh}>{campaigns.error}</Alert>
        {campaigns.loading ? (
          <Skeleton />
        ) : rows.length ? (
          <Table
            label="Campaigns"
            columns={["Campaign", "Status", "Targeted", "Scheduled", "Actions"]}
          >
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <strong>{row.name}</strong>
                  <small>{row.tags.join(", ")}</small>
                </td>
                <td>
                  <CampaignBadge status={row.status} />
                </td>
                <td>{formatNumber(row.targeted)}</td>
                <td>{row.scheduledAt ? formatTime(row.scheduledAt) : "—"}</td>
                <td>
                  <button
                    className="button small"
                    onClick={() => openCampaign(row.id)}
                  >
                    View campaign
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          !campaigns.error && <Empty>No campaigns match this page.</Empty>
        )}
        <Pager {...campaigns} />
      </Panel>
      {create && (
        <CampaignEditor
          onClose={() => setCreate(false)}
          onSaved={(row) => {
            setCreate(false);
            openCampaign(row.id);
          }}
        />
      )}
    </>
  );
}

function CampaignEditor({
  campaign,
  onClose,
  onSaved,
}: {
  campaign?: Campaign;
  onClose: () => void;
  onSaved: (campaign: Campaign) => void;
}) {
  const templates = usePage("/templates?limit=25", isTemplate);
  const [selection, setSelection] = useState({
    id: campaign?.templateId ?? "",
    name: "Current template",
  });
  const { run, busy, error } = useMutation();
  const available = templates.value?.data ?? [];
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void run(
      async () => {
        const name = String(values.get("name") ?? "").trim();
        if (!name || !isId(selection.id))
          throw new Error("Enter a campaign name and choose a template.");
        const body = {
          name,
          templateId: selection.id,
          tags: readTags(values, true),
          variables: parseVariables(String(values.get("variables") ?? "")),
        };
        const row = await data(
          campaign ? route("/campaigns", campaign.id) : "/campaigns",
          isCampaign,
          {
            method: campaign ? "PATCH" : "POST",
            body,
          },
        );
        onSaved(row);
      },
      campaign ? "Draft updated." : "Draft created.",
    );
  }
  return (
    <Dialog
      title={campaign ? "Edit campaign draft" : "Create campaign draft"}
      onClose={onClose}
      busy={busy}
    >
      <form className="form-stack" onSubmit={save}>
        <Field label="Campaign name">
          <input
            name="name"
            required
            maxLength={120}
            defaultValue={campaign?.name}
          />
        </Field>
        <Field label="Message template">
          <select
            name="template"
            required
            value={selection.id}
            onChange={(event) => {
              const chosen = available.find(
                (item) => item.id === event.target.value,
              );
              setSelection({
                id: event.target.value,
                name: chosen?.name ?? "Current template",
              });
            }}
          >
            <option value="">
              {templates.loading ? "Loading templates…" : "Choose a template"}
            </option>
            {selection.id &&
              !available.some((item) => item.id === selection.id) && (
                <option value={selection.id}>{selection.name}</option>
              )}
            {available.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · v{item.version}
              </option>
            ))}
          </select>
        </Field>
        <Alert retry={templates.refresh}>{templates.error}</Alert>
        {!templates.loading &&
          !templates.error &&
          !available.length &&
          !selection.id && (
            <p className="muted">
              Create a template before creating a campaign.
            </p>
          )}
        {(templates.canNext || templates.index > 1) && <Pager {...templates} />}
        <TagField label="Audience tags" initial={campaign?.tags} hint="Add at least one tag. A contact matching any tag is targeted." />
        <Field
          label="Campaign variables"
          hint="Optional JSON object. Missing variables cause skips for affected contacts."
        >
          <textarea
            name="variables"
            rows={4}
            defaultValue={
              campaign && JSON.stringify(campaign.variables, null, 2)
            }
            placeholder={'{"time":"9:00 AM"}'}
          />
        </Field>
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <button className="button primary" disabled={busy || !selection.id}>
            {busy ? "Saving…" : "Save draft"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

type CampaignAction =
  "send" | "schedule" | "pause" | "resume" | "cancel" | "delete";
const actionLabel: Record<CampaignAction, string> = {
  send: "Send now",
  schedule: "Schedule",
  pause: "Pause",
  resume: "Resume",
  cancel: "Cancel campaign",
  delete: "Delete draft",
};
const actionDescription: Record<Exclude<CampaignAction, "schedule">, string> = {
  send: "Start sending to eligible contacts matching the audience tags now.",
  pause: "Stop sending new messages until you resume this campaign.",
  resume:
    "Continue sending eligible pending messages. Organisation-level pauses still apply.",
  cancel:
    "Stop all unsent work. Already accepted messages cannot be recalled, and this action cannot be undone.",
  delete: "Permanently remove this unsent draft.",
};

export function CampaignDetail({
  id,
  admin,
  back,
}: {
  id: string;
  admin: boolean;
  back: () => void;
}) {
  const resource = useRecord(route("/campaigns", id), isCampaign);
  return (
    <>
      <button className="button small back" onClick={back}>
        ← All campaigns
      </button>
      <Alert retry={resource.refresh}>{resource.error}</Alert>
      {resource.loading && <Skeleton />}
      {resource.value && (
        <CampaignOverview
          campaign={resource.value}
          admin={admin}
          refresh={resource.refresh}
          back={back}
        />
      )}
    </>
  );
}
function CampaignOverview({
  campaign,
  admin,
  refresh,
  back,
}: {
  campaign: Campaign;
  admin: boolean;
  refresh: () => void;
  back: () => void;
}) {
  const live = useCampaignLive(campaign.id);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<CampaignAction>();
  const status = live.snapshot?.status ?? campaign.status;
  let actions: CampaignAction[] = [];
  if (admin) {
    if (status === "Draft") actions = ["send", "schedule", "delete"];
    if (status === "Scheduled") actions = ["cancel"];
    if (status === "Running") actions = ["pause", "cancel"];
    if (status === "Paused") actions = ["resume", "cancel"];
  }
  return (
    <>
      <Heading
        title={campaign.name}
        description={
          campaign.scheduledAt
            ? `Scheduled for ${formatTime(campaign.scheduledAt)} (your local time).`
            : "Delivery status and campaign controls."
        }
        action={<CampaignBadge status={status} />}
      />
      <Panel
        title="Campaign settings"
        detail={`Audience tags: ${campaign.tags.join(", ")}`}
      >
        <div className="panel-padding"><code className="block-code">Campaign ID: {campaign.id}</code></div>
        <div className="actions panel-padding">
          {status === "Draft" && (
            <button className="button" onClick={() => setEditing(true)}>
              Edit draft
            </button>
          )}
          {actions.map((control) => (
            <button
              key={control}
              className={`button ${control === "send" || control === "resume" ? "primary" : control === "cancel" || control === "delete" ? "subtle-danger" : ""}`}
              onClick={() => setSelected(control)}
            >
              {actionLabel[control]}
            </button>
          ))}
          {!admin && (
            <span className="muted">
              Only organisation admins can send or control campaigns.
            </span>
          )}
        </div>
      </Panel>
      <LivePanel {...live} />
      {editing && (
        <CampaignEditor
          campaign={campaign}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            refresh();
          }}
        />
      )}
      {selected === "schedule" && (
        <Schedule
          campaign={campaign}
          onClose={() => setSelected(undefined)}
          onSaved={refresh}
        />
      )}
      {selected && selected !== "schedule" && (
        <Confirm
          title={`${actionLabel[selected]}?`}
          description={actionDescription[selected]}
          label={actionLabel[selected]}
          danger={selected === "cancel" || selected === "delete"}
          onClose={() => setSelected(undefined)}
          onConfirm={async () => {
            const path = route("/campaigns", campaign.id);
            if (selected === "delete") {
              await action(path, "DELETE");
              back();
              return;
            }
            if (selected === "send")
              await data(`${path}/launch`, isCampaign, {
                method: "POST",
                body: {},
              });
            else
              await data(`${path}/${selected}`, isCampaign, { method: "POST" });
            refresh();
          }}
        />
      )}
    </>
  );
}

function Schedule({
  campaign,
  onClose,
  onSaved,
}: {
  campaign: Campaign;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { run, error, busy } = useMutation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const local = String(new FormData(event.currentTarget).get("when") ?? "");
    void run(async () => {
      const instant = new Date(local);
      if (
        !Number.isFinite(instant.getTime()) ||
        instant.getTime() <= Date.now()
      )
        throw new Error("Choose a date and time in the future.");
      const localClock = new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000);
      if (localClock.toISOString().slice(0, 16) !== local)
        throw new Error("This local time does not exist in your time zone. Choose another time.");
      // The picker uses local time; the API requires an explicit offset or UTC timestamp.
      await data(`${route("/campaigns", campaign.id)}/launch`, isCampaign, {
        method: "POST",
        body: { scheduledAt: instant.toISOString() },
      });
      onSaved();
      onClose();
    }, "Campaign scheduled.");
  }
  return (
    <Dialog title="Schedule campaign" onClose={onClose} busy={busy}>
      <form className="form-stack" onSubmit={submit}>
        <Field
          label="Send date and time"
          hint={`Local time · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}
        >
          <input required name="when" type="datetime-local" />
        </Field>
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <button className="button primary" disabled={busy}>
            {busy ? "Scheduling…" : "Confirm schedule"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const finalSnapshot = (p: Progress) =>
  (p.status === "Completed" || p.status === "Cancelled") &&
  p.queued + p.retrying === 0;
type RatePoint = { time: string; rate: number };

/** Use one authenticated stream; poll only while its updates are unavailable. */
function useCampaignLive(id: string) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<Progress>();
  const [points, setPoints] = useState<RatePoint[]>([]);
  const [connection, setConnection] = useState("Connecting");
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const path = route("/campaigns", id);
    let stream: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastFrame = 0;
    let lastMeasured = "";
    let done = false;
    const stop = () => {
      done = true;
      stream?.close();
      clearTimeout(timer);
    };
    function update(progress: Progress, mode: string) {
      if (
        done ||
        abort.signal.aborted ||
        progress.campaignId !== id ||
        progress.measuredAt < lastMeasured
      )
        return;
      if (progress.measuredAt !== lastMeasured && !finalSnapshot(progress)) {
        setPoints((previous) => [
          ...previous.slice(-23),
          { time: progress.measuredAt, rate: progress.sendRate },
        ]);
      }
      lastMeasured = progress.measuredAt;
      setSnapshot(progress);
      setConnection(finalSnapshot(progress) ? "Final snapshot" : mode);
      setError("");
      if (finalSnapshot(progress)) stop();
    }
    function connect() {
      if (done || abort.signal.aborted) return;
      stream?.close();
      stream = new EventSource(apiPath(`${path}/events`));
      stream.addEventListener("progress", (event: MessageEvent<string>) => {
        try {
          const progress = readData(JSON.parse(event.data), isProgress);
          lastFrame = Date.now();
          update(progress, "Live");
        } catch (failure) {
          setError(messageOf(failure));
        }
      });
      stream.addEventListener("stream-error", (event: MessageEvent<string>) => {
        let payload: unknown;
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!isObject(payload) || !isProblem(payload.error)) return;
        if (
          ["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"].includes(
            payload.error.code,
          )
        ) {
          stop();
          setSnapshot(undefined);
          setPoints([]);
          setConnection("Disconnected");
          setError("You no longer have access to this campaign.");
          if (payload.error.code === "UNAUTHORIZED")
            window.dispatchEvent(new Event(sessionExpiredEvent));
        }
      });
      stream.onerror = () => {
        if (!done) setConnection("Reconnecting");
      };
    }
    async function fallback() {
      if (done || abort.signal.aborted) return;
      if (Date.now() - lastFrame >= 7_000) {
        try {
          const progress = await data(`${path}/progress`, isProgress, {
            signal: abort.signal,
          });
          update(progress, "Polling while SSE reconnects");
        } catch (failure) {
          if (abort.signal.aborted) return;
          setError(messageOf(failure));
          if (
            failure instanceof ApiError &&
            [401, 403, 404].includes(failure.status)
          ) {
            stop();
            setSnapshot(undefined);
            setPoints([]);
            setConnection("Disconnected");
          } else setConnection("Reconnecting");
        }
        if (!done && stream?.readyState === EventSource.CLOSED) connect();
      }
      if (!done && !abort.signal.aborted)
        timer = setTimeout(() => void fallback(), 7_000);
    }
    connect();
    timer = setTimeout(() => void fallback(), 7_000);
    return () => {
      stop();
      abort.abort();
    };
  }, [id, revision]);
  return {
    snapshot,
    points,
    connection,
    error,
    reconnect: () => {
      setError("");
      setConnection("Connecting");
      setRevision((value) => value + 1);
    },
  };
}

function LivePanel({
  snapshot,
  points,
  connection,
  error,
  reconnect,
}: ReturnType<typeof useCampaignLive>) {
  const peak = Math.max(1, ...points.map((point) => point.rate));
  return (
    <Panel
      title="Delivery progress"
      action={
        <Badge tone={connection === "Live" ? "green" : "neutral"}>
          <span role="status">{connection}</span>
        </Badge>
      }
    >
      <Alert retry={reconnect}>{error}</Alert>
      {!snapshot && !error && <Skeleton rows={3} />}
      {snapshot && (
        <div className="panel-padding live">
          {snapshot.initializing && (
            <p className="notice">
              Preparing the audience. Counts will grow as contacts are queued.
            </p>
          )}
          {snapshot.organisationSendingPaused && (
            <p className="notice">Sending is paused for this organisation.</p>
          )}
          <div className="stats-grid">
            <Stat label="Targeted" value={formatNumber(snapshot.targeted)} />
            <Stat label="Sent" value={formatNumber(snapshot.sent)} />
            <Stat
              label={
                snapshot.averageSendRate === null ? "Send rate" : "Final rate"
              }
              value={`${(snapshot.averageSendRate ?? snapshot.sendRate).toFixed(2)}/s`}
            />
            <Stat
              label="Pending retries"
              value={formatNumber(snapshot.pendingRetries)}
              detail={`${formatNumber(snapshot.cumulativeRetries)} net retry attempts`}
            />
          </div>
          <div className="chart-grid">
            <section className="inset">
              <h3>Delivery breakdown</h3>
              <div className="stack-chart" aria-hidden="true">
                {bucketNames.map((bucket) => (
                  <span
                    key={bucket}
                    className={`series-${bucket}`}
                    style={{ flexGrow: snapshot[bucket] }}
                    hidden={!snapshot[bucket]}
                  />
                ))}
              </div>
              <dl className="legend">
                {bucketNames.map((bucket) => (
                  <div key={bucket}>
                    <dt>
                      <i className={`series-${bucket}`} aria-hidden="true" />
                      {bucket}
                    </dt>
                    <dd>{formatNumber(snapshot[bucket])}</dd>
                  </div>
                ))}
              </dl>
            </section>
            <section className="inset">
              <h3>Throughput history</h3>
              <p className="muted">Recent samples in this session · sent/s</p>
              {points.length ? (
                <div
                  className="rate-chart"
                  role="img"
                  aria-label={`Last ${points.length} throughput samples, latest ${points.at(-1)?.rate.toFixed(2)} sent per second`}
                >
                  {points.map((point) => (
                    <span
                      key={point.time}
                      style={{
                        height: `${Math.max(2, (point.rate / peak) * 100)}%`,
                      }}
                      title={`${formatTime(point.time)}: ${point.rate.toFixed(2)}/s`}
                    />
                  ))}
                </div>
              ) : (
                <Empty>No throughput history collected.</Empty>
              )}
            </section>
          </div>
          <small className="muted">
            Last update{" "}
            <time dateTime={snapshot.measuredAt}>
              {formatTime(snapshot.measuredAt)}
            </time>
          </small>
        </div>
      )}
    </Panel>
  );
}

export function OpenMonitor({
  openCampaign,
}: {
  openCampaign: (id: string) => void;
}) {
  return (
    <>
      <Heading
        title="Campaign monitor"
        description="Open a campaign by ID to follow live delivery."
      />
      <Panel title="Open campaign">
        <form
          className="toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            const id = String(
              new FormData(event.currentTarget).get("campaignId") ?? "",
            ).trim();
            if (isId(id)) openCampaign(id.toLowerCase());
          }}
        >
          <Field label="Campaign ID">
            <input
              name="campaignId"
              required
              pattern="[a-fA-F0-9]{24}"
              title="24 hexadecimal characters"
            />
          </Field>
          <button className="button primary">Open monitor</button>
        </form>
      </Panel>
    </>
  );
}
