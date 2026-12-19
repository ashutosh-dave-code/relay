"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { action, data, isPreview, isTemplate, route } from "./api";
import type { Preview, Template } from "./api";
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
  filterText,
  formatTime,
  useMutation,
  usePage,
} from "./ui";

export function Templates() {
  const records = usePage("/templates?limit=25", isTemplate);
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<Template | "new" | null>(null);
  const [remove, setRemove] = useState<Template>();
  const rows =
    records.value?.data.filter((item) =>
      filterText(search, item.name, item.body),
    ) ?? [];
  return (
    <>
      <Heading
        title="Templates"
        description="Write reusable messages and preview personalised variables."
        action={
          <button className="button primary" onClick={() => setEditor("new")}>
            New template
          </button>
        }
      />
      <Panel title="Message library">
        <div className="toolbar">
          <Search value={search} onChange={setSearch} />
        </div>
        <Alert retry={records.refresh}>{records.error}</Alert>
        {records.loading ? (
          <Skeleton />
        ) : rows.length ? (
          <Table
            label="Message templates"
            columns={["Template", "Version", "Updated", "Actions"]}
          >
            {rows.map((item) => (
              <tr key={item.id}>
                <td>
                  <strong>{item.name}</strong>
                  <small className="truncate-cell">{item.body}</small>
                </td>
                <td>
                  <Badge>v{item.version}</Badge>
                </td>
                <td>{formatTime(item.updatedAt)}</td>
                <td>
                  <div className="actions">
                    <button
                      className="button small"
                      onClick={() => setEditor(item)}
                    >
                      Edit and preview
                    </button>
                    <button
                      className="button small subtle-danger"
                      onClick={() => setRemove(item)}
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          !records.error && <Empty>No templates match this page.</Empty>
        )}
        <Pager {...records} />
      </Panel>
      {editor && (
        <TemplateEditor
          template={editor === "new" ? undefined : editor}
          onClose={() => setEditor(null)}
          onSaved={records.refresh}
        />
      )}
      {remove && (
        <Confirm
          title="Delete template?"
          label="Delete template"
          description={`“${remove.name}” will no longer be available for new campaign launches. Previously pinned versions are unchanged.`}
          onClose={() => setRemove(undefined)}
          onConfirm={async () => {
            await action(route("/templates", remove.id), "DELETE");
            records.refresh();
          }}
        />
      )}
    </>
  );
}

function TemplateEditor({
  template,
  onClose,
  onSaved,
}: {
  template?: Template;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(template?.name ?? "");
  const [body, setBody] = useState(template?.body ?? "");
  const [values, setValues] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview>();
  const [discard, setDiscard] = useState(false);
  const save = useMutation();
  const sample = useMutation();
  const variables = [
    ...new Set(
      Array.from(
        body.matchAll(/\{\{\s*([A-Za-z][\w]*)\s*\}\}/g),
        (match) => match[1],
      ),
    ),
  ];
  const dirty =
    name !== (template?.name ?? "") || body !== (template?.body ?? "");

  function persist(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save.run(
      async () => {
        if (!name.trim() || !body.trim())
          throw new Error("Enter a template name and message.");
        await data(
          template ? route("/templates", template.id) : "/templates",
          isTemplate,
          {
            method: template ? "PATCH" : "POST",
            body: { name: name.trim(), body },
          },
        );
        onSaved();
        onClose();
      },
      template ? "Template updated." : "Template created.",
    );
  }
  return (
    <Dialog
      title={template ? "Edit template" : "New template"}
      busy={save.busy || sample.busy}
      onClose={() => {
        if (dirty) setDiscard(true);
        else onClose();
      }}
    >
      <form className="form-stack" onSubmit={persist}>
        <Field label="Template name">
          <input
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          label="Message"
          hint="Use placeholders such as {{firstName}}. Messages are plain text."
        >
          <textarea
            required
            rows={6}
            maxLength={5000}
            disabled={sample.busy}
            value={body}
            onChange={(event) => {
              setBody(event.target.value);
              setPreview(undefined);
            }}
          />
        </Field>
        <section className="inset">
          <h3>Variable preview</h3>
          {variables.length > 0 && (
            <div className="form-grid">
              {variables.map((variable) => (
                <Field key={variable} label={variable}>
                  <input
                    disabled={sample.busy}
                    value={values[variable] ?? ""}
                    onChange={(event) => {
                      setValues({ ...values, [variable]: event.target.value });
                      setPreview(undefined);
                    }}
                  />
                </Field>
              ))}
            </div>
          )}
          <button
            type="button"
            className="button"
            disabled={!body.trim() || sample.busy || save.busy}
            onClick={() => {
              void sample.run(async () => {
                const supplied = Object.fromEntries(
                  variables
                    .filter((key) => values[key]?.trim())
                    .map((key) => [key, values[key]]),
                );
                setPreview(
                  await data("/templates/preview", isPreview, {
                    method: "POST",
                    body: { body, variables: supplied },
                  }),
                );
              });
            }}
          >
            {sample.busy ? "Rendering…" : "Preview message"}
          </button>
          <Alert>{sample.error || preview?.reason?.message}</Alert>
          {preview?.rendered !== null && preview?.rendered !== undefined && (
            <pre className="message-preview">{preview.rendered}</pre>
          )}
        </section>
        <Alert>{save.error}</Alert>
        {discard && (
          <div className="alert">
            <span>Discard unsaved changes?</span>
            <div className="actions">
              <button
                type="button"
                className="button small"
                onClick={() => setDiscard(false)}
              >
                Keep editing
              </button>
              <button
                type="button"
                className="button small danger"
                onClick={onClose}
              >
                Discard
              </button>
            </div>
          </div>
        )}
        <div className="dialog-actions">
          <button
            className="button primary"
            disabled={save.busy || sample.busy}
          >
            {save.busy ? "Saving…" : "Save template"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
