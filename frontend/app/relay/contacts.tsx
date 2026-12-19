"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  action,
  data,
  isContact,
  isId,
  isImport,
  isImportRow,
  messageOf,
  readTags,
  parseVariables,
  route,
} from "./api";
import type { Contact, ImportJob } from "./api";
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
  Table,
  TagField,
  filterText,
  formatNumber,
  useMutation,
  usePage,
} from "./ui";

export function Contacts() {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [editor, setEditor] = useState<Contact | "new" | null>(null);
  const [confirmation, setConfirmation] = useState<{
    contact: Contact;
    kind: "delete" | "opt-out";
  }>();
  const [imports, setImports] = useState(false);
  const records = usePage(
    `/contacts?limit=25${tag ? `&tag=${encodeURIComponent(tag)}` : ""}`,
    isContact,
  );
  const contacts =
    records.value?.data.filter((c) =>
      filterText(query, c.name, c.email, c.phone, ...c.tags),
    ) ?? [];
  return (
    <>
      <Heading
        title="Contacts"
        description="Manage your audience, consent, and CSV imports."
        action={
          <div className="actions">
            <button
              className="button"
              onClick={() => setImports(!imports)}
              aria-expanded={imports}
            >
              {imports ? "Hide CSV import" : "Import CSV"}
            </button>
            <button className="button primary" onClick={() => setEditor("new")}>
              Add contact
            </button>
          </div>
        }
      />
      {/* Keep the current import in memory when collapsing its panel. */}
      <div hidden={!imports}>
        <CsvImports onComplete={records.refresh} />
      </div>
      <Panel
        title="Audience"
        detail="Search the loaded page or filter all contacts by tag."
      >
        <form
          className="toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get("tag");
            if (typeof value === "string") setTag(value.trim().toLowerCase());
          }}
        >
          <Search value={query} onChange={setQuery} />
          <label className="search">
            <span className="sr-only">Audience tag</span>
            <input name="tag" placeholder="Filter by tag" maxLength={64} />
          </label>
          <button className="button" type="submit">
            Apply tag
          </button>
        </form>
        <Alert retry={records.refresh}>{records.error}</Alert>
        {records.loading ? (
          <Skeleton />
        ) : contacts.length ? (
          <Table
            label="Contacts"
            columns={["Contact", "Tags", "Consent", "Actions"]}
          >
            {contacts.map((contact) => (
              <tr key={contact.id}>
                <td>
                  <strong>{contact.name}</strong>
                  <small>
                    {[contact.email, contact.phone].filter(Boolean).join(" · ")}
                  </small>
                </td>
                <td>
                  <div className="tags">
                    {contact.tags.map((item) => (
                      <Badge key={item}>{item}</Badge>
                    ))}
                    {!contact.tags.length && "—"}
                  </div>
                </td>
                <td>
                  <Badge tone={contact.optedOutAt ? "amber" : "green"}>
                    {contact.optedOutAt ? "Opted out" : "Available"}
                  </Badge>
                </td>
                <td>
                  <div className="actions">
                    <button
                      className="button small"
                      onClick={() => setEditor(contact)}
                    >
                      Edit
                    </button>
                    {!contact.optedOutAt && (
                      <button
                        className="button small"
                        onClick={() =>
                          setConfirmation({ contact, kind: "opt-out" })
                        }
                      >
                        Opt out
                      </button>
                    )}
                    <button
                      className="button small subtle-danger"
                      onClick={() =>
                        setConfirmation({ contact, kind: "delete" })
                      }
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          !records.error && <Empty>No contacts match this page.</Empty>
        )}
        <Pager {...records} />
      </Panel>
      {editor && (
        <ContactEditor
          contact={editor === "new" ? undefined : editor}
          onClose={() => setEditor(null)}
          onSaved={records.refresh}
        />
      )}
      {confirmation && (
        <Confirm
          title={
            confirmation.kind === "delete"
              ? "Delete contact?"
              : "Opt out contact?"
          }
          label={confirmation.kind === "delete" ? "Delete contact" : "Opt out"}
          description={
            confirmation.kind === "delete"
              ? `${confirmation.contact.name} will be removed from the audience. Imported duplicates cannot restore this address.`
              : `${confirmation.contact.name} will not receive any remaining unsent messages. Editing or importing cannot undo this choice.`
          }
          onClose={() => setConfirmation(undefined)}
          onConfirm={async () => {
            const path = route("/contacts", confirmation.contact.id);
            if (confirmation.kind === "delete") await action(path, "DELETE");
            else await data(`${path}/opt-out`, isContact, { method: "POST" });
            records.refresh();
          }}
        />
      )}
    </>
  );
}

function ContactEditor({
  contact,
  onSaved,
  onClose,
}: {
  contact?: Contact;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { run, busy, error } = useMutation();
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(
      async () => {
        const name = String(fields.get("name") ?? "").trim();
        const email = String(fields.get("email") ?? "").trim();
        const phone = String(fields.get("phone") ?? "").trim();
        if (!name || (!email && !phone))
          throw new Error(
            "Enter a name and at least one email address or international phone number.",
          );
        if (phone && !phone.startsWith("+"))
          throw new Error(
            "Include the international country code, such as +12025550123.",
          );
        const body = {
          name,
          email: email || null,
          phone: phone || null,
          tags: readTags(fields),
          attributes: parseVariables(String(fields.get("attributes") ?? "")),
        };
        await data(
          contact ? route("/contacts", contact.id) : "/contacts",
          isContact,
          { method: contact ? "PATCH" : "POST", body },
        );
        onSaved();
        onClose();
      },
      contact ? "Contact updated." : "Contact added.",
    );
  }
  return (
    <Dialog
      title={contact ? "Edit contact" : "Add contact"}
      busy={busy}
      onClose={onClose}
    >
      <form className="form-stack" onSubmit={save}>
        <Field label="Full name">
          <input
            name="name"
            autoComplete="off"
            required
            maxLength={120}
            defaultValue={contact?.name}
          />
        </Field>
        <div className="form-grid">
          <Field label="Email address">
            <input
              name="email"
              type="email"
              autoComplete="off"
              maxLength={254}
              defaultValue={contact?.email ?? ""}
            />
          </Field>
          <Field label="Phone" hint="International format, e.g. +12025550123">
            <input
              name="phone"
              type="tel"
              autoComplete="off"
              maxLength={40}
              defaultValue={contact?.phone ?? ""}
            />
          </Field>
        </div>
        <TagField label="Tags" initial={contact?.tags} />
        <Field
          label="Custom fields"
          hint="Optional JSON object with scalar values."
        >
          <textarea
            name="attributes"
            rows={3}
            defaultValue={
              contact && JSON.stringify(contact.attributes, null, 2)
            }
            placeholder={'{"firstName":"Ada"}'}
          />
        </Field>
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? "Saving…" : "Save contact"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function CsvImports({ onComplete }: { onComplete: () => void }) {
  const [job, setJob] = useState<ImportJob>();
  const [selectedId, setSelectedId] = useState("");
  const [pollError, setPollError] = useState("");
  const [revision, setRevision] = useState(0);
  const mutation = useMutation();

  useEffect(() => {
    if (!selectedId) return;
    const abort = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const update = await data(
          route("/contact-imports", selectedId),
          isImport,
          { signal: abort.signal },
        );
        if (abort.signal.aborted) return;
        setJob(update);
        if (update.status === "completed") onComplete();
        if (update.status === "queued" || update.status === "running")
          timeout = setTimeout(() => void poll(), 2_000);
      } catch (error) {
        if (!abort.signal.aborted) setPollError(messageOf(error));
      }
    }
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timeout);
    };
  }, [selectedId, revision, onComplete]);

  function open(id: string, current?: ImportJob) {
    setPollError("");
    setJob(current);
    setSelectedId(id);
    setRevision((value) => value + 1);
  }
  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = new FormData(form);
    void mutation.run(async () => {
      const file = payload.get("file");
      if (
        !(file instanceof File) ||
        !file.name.toLowerCase().endsWith(".csv") ||
        file.size === 0
      )
        throw new Error("Choose a nonempty CSV file.");
      if (file.size > 8 * 1024 ** 2)
        throw new Error("CSV files must be 8 MiB or smaller.");
      const created = await data("/contact-imports", isImport, {
        method: "POST",
        body: payload,
      });
      form.reset();
      open(created.id, created);
    }, "Import queued.");
  }
  return (
    <Panel
      title="Import contacts"
      detail="Upload up to 20,000 UTF-8 CSV records (8 MiB). Include name and email or phone; separate tags with semicolons."
    >
      <div className="split-content">
        <form className="form-stack" onSubmit={upload}>
          <Field label="CSV file">
            <input name="file" type="file" accept=".csv,text/csv" required />
          </Field>
          <button className="button primary" disabled={mutation.busy}>
            {mutation.busy ? "Uploading…" : "Upload CSV"}
          </button>
        </form>
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            const id = String(
              new FormData(event.currentTarget).get("importId") ?? "",
            ).trim();
            if (isId(id)) open(id);
          }}
        >
          <Field label="Existing import ID">
            <input
              name="importId"
              required
              pattern="[a-fA-F0-9]{24}"
              maxLength={24}
            />
          </Field>
          <button className="button">Open import</button>
        </form>
      </div>
      <Alert>{mutation.error}</Alert>
      <Alert
        retry={() => {
          setPollError("");
          setRevision((value) => value + 1);
        }}
      >
        {pollError}
      </Alert>
      {selectedId && !job && !pollError && <Skeleton rows={2} />}
      {job && (
        <div className="inset">
          <div className="line-spread">
            <div>
              <strong>Import status</strong>
              <code className="block-code">{job.id}</code>
            </div>
            <Badge
              tone={
                job.status === "failed"
                  ? "red"
                  : job.status === "completed"
                    ? "green"
                    : "blue"
              }
            >
              {job.status}
            </Badge>
          </div>
          {job.status !== "failed" && (
            <progress
              aria-label="CSV records processed"
              max={Math.max(1, job.totalRows ?? 1)}
              value={
                job.totalRows === null
                  ? undefined
                  : job.totalRows === 0 && job.status === "completed"
                    ? 1
                    : job.processed
              }
            />
          )}
          <p>
            {formatNumber(job.processed)}
            {job.totalRows !== null && ` / ${formatNumber(job.totalRows)}`}{" "}
            processed · {formatNumber(job.imported)} imported ·{" "}
            {formatNumber(job.invalid)} invalid · {formatNumber(job.duplicate)}{" "}
            duplicates
          </p>
          <Alert>{job.error?.message}</Alert>
          {(job.status === "completed" ||
            job.status === "failed" ||
            job.invalid + job.duplicate > 0) && (
            <ImportReport key={`${job.id}:${job.status}`} id={job.id} />
          )}
        </div>
      )}
    </Panel>
  );
}

function ImportReport({ id }: { id: string }) {
  const [outcome, setOutcome] = useState("");
  const rows = usePage(
    `${route("/contact-imports", id)}/report?limit=25${outcome ? `&outcome=${outcome}` : ""}`,
    isImportRow,
  );
  return (
    <section className="report">
      <div className="line-spread">
        <h3>Row report</h3>
        <div className="actions">
          <label className="sr-only" htmlFor="outcome-filter">
            Row outcome
          </label>
          <select
            id="outcome-filter"
            value={outcome}
            onChange={(event) => setOutcome(event.target.value)}
          >
            <option value="">Invalid and duplicate</option>
            <option value="invalid">Invalid only</option>
            <option value="duplicate">Duplicate only</option>
            <option value="imported">Imported only</option>
          </select>
          <button className="button small" onClick={rows.refresh}>
            Refresh
          </button>
        </div>
      </div>
      <Alert retry={rows.refresh}>{rows.error}</Alert>
      {rows.loading ? (
        <Skeleton rows={2} />
      ) : rows.value?.data.length ? (
        <Table
          label="Import row report"
          columns={["CSV record", "Outcome", "Reason"]}
        >
          {rows.value.data.map((row) => (
            <tr key={row.rowNumber}>
              <td>{row.rowNumber}</td>
              <td>{row.outcome}</td>
              <td>{row.reason ?? "—"}</td>
            </tr>
          ))}
        </Table>
      ) : (
        !rows.error && <Empty>No rows for this outcome.</Empty>
      )}
      <Pager {...rows} />
    </section>
  );
}
