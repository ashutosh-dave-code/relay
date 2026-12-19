"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import {
  action,
  data,
  isIssuedKey,
  isKey,
  isMetric,
  route,
  scopes,
} from "./api";
import type { ApiKey, IssuedKey, OrganisationMetric } from "./api";
import {
  Alert,
  Badge,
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
  filterText,
  formatNumber,
  formatTime,
  useMutation,
  usePage,
} from "./ui";

export function Keys() {
  const records = usePage("/api-keys?limit=25", isKey);
  const [search, setSearch] = useState("");
  const [create, setCreate] = useState(false);
  const [issued, setIssued] = useState<IssuedKey>();
  const [revoke, setRevoke] = useState<ApiKey>();
  const rows =
    records.value?.data.filter((item) =>
      filterText(search, item.label, ...item.scopes),
    ) ?? [];
  return (
    <>
      <Heading
        title="API keys"
        description="Issue and revoke scoped credentials for your organisation."
        action={
          <button className="button primary" onClick={() => setCreate(true)}>
            Create key
          </button>
        }
      />
      <Panel
        title="Organisation keys"
        detail="Existing secrets cannot be recovered."
      >
        <div className="toolbar">
          <Search value={search} onChange={setSearch} />
        </div>
        <Alert retry={records.refresh}>{records.error}</Alert>
        {records.loading ? (
          <Skeleton />
        ) : rows.length ? (
          <Table
            label="API keys"
            columns={["Label", "Scopes", "Created", "Status", "Actions"]}
          >
            {rows.map((key) => (
              <tr key={key.id}>
                <td>
                  <strong>{key.label}</strong>
                </td>
                <td>
                  <div className="tags">
                    {key.scopes.map((scope) => (
                      <Badge key={scope}>{scope}</Badge>
                    ))}
                  </div>
                </td>
                <td>{formatTime(key.createdAt)}</td>
                <td>
                  <Badge tone={key.revokedAt ? "red" : "green"}>
                    {key.revokedAt ? "Revoked" : "Active"}
                  </Badge>
                </td>
                <td>
                  {!key.revokedAt && (
                    <button
                      className="button small subtle-danger"
                      onClick={() => setRevoke(key)}
                    >
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          !records.error && <Empty>No keys match this page.</Empty>
        )}
        <Pager {...records} />
      </Panel>
      {create && (
        <CreateKey
          onClose={() => setCreate(false)}
          onCreated={(key) => {
            setCreate(false);
            setIssued(key);
            records.first();
            records.refresh();
          }}
        />
      )}
      {issued && (
        <IssuedSecret
          value={issued.secret}
          onClose={() => setIssued(undefined)}
        />
      )}
      {revoke && (
        <Confirm
          title="Revoke API key?"
          label="Revoke key"
          description={`“${revoke.label}” will immediately stop authenticating requests.`}
          onClose={() => setRevoke(undefined)}
          onConfirm={async () => {
            await action(route("/api-keys", revoke.id), "DELETE");
            records.refresh();
          }}
        />
      )}
    </>
  );
}

function CreateKey({
  onCreated,
  onClose,
}: {
  onCreated: (key: IssuedKey) => void;
  onClose: () => void;
}) {
  const { run, busy, error } = useMutation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void run(async () => {
      const label = String(values.get("label") ?? "").trim();
      const chosen = scopes.filter((scope) =>
        values.getAll("scope").includes(scope),
      );
      if (!label || chosen.length === 0)
        throw new Error("Enter a label and choose at least one scope.");
      onCreated(
        await data("/api-keys", isIssuedKey, {
          method: "POST",
          body: { label, scopes: chosen },
        }),
      );
    }, "API key created.");
  }
  return (
    <Dialog title="Create API key" onClose={onClose} busy={busy}>
      <form className="form-stack" onSubmit={submit}>
        <Field label="Key label">
          <input
            name="label"
            required
            maxLength={80}
            placeholder="Campaign automation"
          />
        </Field>
        <fieldset className="checkboxes">
          <legend>Permission scopes</legend>
          {scopes.map((scope) => (
            <label key={scope}>
              <input type="checkbox" name="scope" value={scope} />
              {scope}
            </label>
          ))}
        </fieldset>
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <button className="button primary" disabled={busy}>
            {busy ? "Creating…" : "Create key"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function IssuedSecret({
  value,
  onClose,
}: {
  value: string;
  onClose: () => void;
}) {
  const copy = useMutation();
  const [copied, setCopied] = useState(false);
  return (
    <Dialog title="Copy your API key" onClose={onClose}>
      <p className="muted">
        This is the only time the secret is shown. Save it in a secure
        credential store.
      </p>
      {/* Never put the raw secret in a URL, local storage, telemetry, or a toast. */}
      <Field label="One-time secret">
        <textarea
          readOnly
          rows={3}
          value={value}
          onFocus={(event) => event.target.select()}
          spellCheck={false}
        />
      </Field>
      <Alert>
        {copy.error &&
          "Automatic copy failed. Select and copy the secret manually."}
      </Alert>
      <div className="dialog-actions">
        <button className="button" onClick={onClose}>
          Done
        </button>
        <button
          className="button primary"
          disabled={copy.busy}
          onClick={() =>
            void copy.run(
              async () => { await navigator.clipboard.writeText(value); setCopied(true); },
            )
          }
        >
          {copied ? "Copied" : "Copy key"}
        </button>
      </div>
    </Dialog>
  );
}

export function Operator() {
  const organisations = usePage("/operator/organisations?limit=25", isMetric);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<OrganisationMetric>();
  const all = organisations.value?.data ?? [];
  const rows = all.filter((org) =>
    filterText(filter, org.name, org.slug, org.plan),
  );
  const paused = all.filter((org) => org.sendingPaused).length;
  return (
    <>
      <Heading
        title="Operations"
        description="Monitor organisation queues, plan limits, and delivery health."
        action={
          <button
            className="button"
            disabled={organisations.loading}
            onClick={organisations.refresh}
          >
            Refresh metrics
          </button>
        }
      />
      {organisations.value && (
        <div className="stats-grid">
          <Stat
            label="Organisations"
            value={all.length}
            detail="On this page"
          />
          <Stat
            label="Queued messages"
            value={formatNumber(
              all.reduce((sum, org) => sum + org.queueDepth, 0),
            )}
            detail="Across this page"
          />
          <Stat
            label="Current throughput"
            value={`${all.reduce((sum, org) => sum + org.throughput, 0).toFixed(1)}/s`}
            detail="Trailing 10 seconds"
          />
          <Stat label="Paused" value={paused} detail="On this page" />
        </div>
      )}
      <Panel
        title="Organisation metrics"
        detail="Throughput uses the past 10 seconds. Failure rate covers terminal outcomes in the past minute."
      >
        <div className="toolbar">
          <Search value={filter} onChange={setFilter} />
        </div>
        <Alert retry={organisations.refresh}>{organisations.error}</Alert>
        {organisations.loading ? (
          <Skeleton />
        ) : rows.length ? (
          <Table
            label="Organisation metrics"
            columns={[
              "Organisation",
              "Plan limit",
              "Queue",
              "Throughput",
              "Failure rate",
              "Sending",
              "Actions",
            ]}
          >
            {rows.map((org) => (
              <tr key={org.organisationId}>
                <td>
                  <strong>{org.name}</strong>
                  <small>{org.slug}</small>
                </td>
                <td className="capitalize">
                  {org.plan}
                  <small>{org.messagesPerSecond}/s limit</small>
                </td>
                <td>{formatNumber(org.queueDepth)}</td>
                <td>{org.throughput.toFixed(1)}/s</td>
                <td>{(org.failureRate * 100).toFixed(1)}%</td>
                <td>
                  <Badge tone={org.sendingPaused ? "amber" : "green"}>
                    {org.sendingPaused ? "Paused" : "Enabled"}
                  </Badge>
                </td>
                <td>
                  <button
                    className="button small"
                    onClick={() => setSelected(org)}
                  >
                    {org.sendingPaused ? "Resume" : "Pause"}
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          !organisations.error && (
            <Empty>No organisations match this page.</Empty>
          )
        )}
        <Pager {...organisations} />
      </Panel>
      {selected && (
        <Confirm
          title={
            selected.sendingPaused
              ? "Resume organisation?"
              : "Pause organisation?"
          }
          label={
            selected.sendingPaused
              ? "Resume organisation"
              : "Pause organisation"
          }
          danger={!selected.sendingPaused}
          description={
            selected.sendingPaused
              ? `Allow eligible campaigns in ${selected.name} to send again. Individually paused campaigns remain paused.`
              : `Stop new sends for ${selected.name}. Other organisations are unaffected.`
          }
          onClose={() => setSelected(undefined)}
          onConfirm={async () => {
            await action(
              `${route("/operator/organisations", selected.organisationId)}/${selected.sendingPaused ? "resume" : "pause"}`,
              "POST",
            );
            organisations.refresh();
          }}
        />
      )}
    </>
  );
}
