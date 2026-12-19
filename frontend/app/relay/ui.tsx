"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { data, messageOf, page } from "./api";

type Loader<T> = (path: string, signal: AbortSignal) => Promise<T>;
type Validator<T> = (value: unknown) => value is T;
type QueryResult<T> = { key: string; value?: T; error?: string };

/** A late response from another page, filter, or tenant must never replace the active view. */
export function useQuery<T>(path: string, load: Loader<T>) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<QueryResult<T>>();
  const key = `${revision}:${path}`;
  useEffect(() => {
    const abort = new AbortController();
    void load(path, abort.signal).then(
      (value) => {
        if (!abort.signal.aborted) setResult({ key, value });
      },
      (error: unknown) => {
        if (!abort.signal.aborted) setResult({ key, error: messageOf(error) });
      },
    );
    return () => abort.abort();
  }, [path, key, load]);
  const current = result?.key === key ? result : undefined;
  return {
    value: current?.value,
    loading: !current,
    error: current?.error,
    refresh: useCallback(() => setRevision((value) => value + 1), []),
  };
}

export function useRecord<T>(path: string, validate: Validator<T>) {
  return useQuery(
    path,
    useCallback((url, signal) => data(url, validate, { signal }), [validate]),
  );
}

/** Cursor history allows a previous-page action without asking the API for an offset. */
export function usePage<T>(path: string, validate: Validator<T>) {
  const [position, setPosition] = useState<{
    path: string;
    history: Array<string | number | null>;
  }>({
    path,
    history: [null],
  });
  const history = position.path === path ? position.history : [null];
  const cursor = history.at(-1);
  const suffix =
    cursor === null || cursor === undefined
      ? ""
      : `${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`;
  const resource = useQuery(
    path + suffix,
    useCallback((url, signal) => page(url, validate, signal), [validate]),
  );
  const next = resource.value?.nextCursor;
  return {
    ...resource,
    index: history.length,
    canNext: next !== null && next !== undefined,
    previous: () => {
      if (history.length > 1)
        setPosition({ path, history: history.slice(0, -1) });
    },
    next: () => {
      if (next !== null && next !== undefined)
        setPosition({ path, history: [...history, next] });
    },
    first: () => setPosition({ path, history: [null] }),
  };
}

const ToastContext = createContext<(message: string) => void>(() => undefined);
export function Toasts({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const notify = useCallback((message: string) => {
    clearTimeout(timer.current);
    setToast(message);
    timer.current = setTimeout(() => setToast(""), 5_000);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div className="toast-region" aria-live="polite">
        {toast && (
          <div className="toast">
            <span>{toast}</span>
            <button
              className="icon-button"
              aria-label="Dismiss notification"
              onClick={() => setToast("")}
            >
              ×
            </button>
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export function useMutation() {
  const notify = useContext(ToastContext);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<void>, success?: string) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
      if (success) notify(success);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

export function Heading({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <header className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </header>
  );
}
export function Panel({
  title,
  detail,
  action,
  children,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <header className="panel-heading">
        <div>
          <h2>{title}</h2>
          {detail && <p>{detail}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "blue" | "green" | "amber" | "red";
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
export function CampaignBadge({ status }: { status: string }) {
  const tone =
    status === "Completed"
      ? "green"
      : status === "Paused"
        ? "amber"
        : status === "Cancelled"
          ? "red"
          : ["Running", "Scheduled"].includes(status)
            ? "blue"
            : "neutral";
  return <Badge tone={tone}>{status}</Badge>;
}
export function Alert({
  children,
  retry,
}: {
  children?: ReactNode;
  retry?: () => void;
}) {
  return children ? (
    <div role="alert" className="alert">
      <span>{children}</span>
      {retry && (
        <button className="button small" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  ) : null;
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" className="skeleton-stack">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, index) => (
        <div className="skeleton" key={index} />
      ))}
    </div>
  );
}
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
export function Search({
  value,
  onChange,
  label = "Search this page",
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  return (
    <label className="search">
      <span className="sr-only">{label}</span>
      <input
        type="search"
        value={value}
        placeholder={label}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function TagField({ label, initial = [], hint }: { label: string; initial?: string[]; hint?: string }) {
  const id = useId();
  const [tags, setTags] = useState(initial);
  const [draft, setDraft] = useState("");
  const candidate = draft.trim().toLowerCase();
  function add() {
    if (!candidate || tags.length >= 30) return;
    if (!tags.includes(candidate)) setTags([...tags, candidate]);
    setDraft("");
  }
  return <div className="field">
    <label htmlFor={id}><strong>{label}</strong></label>
    <div className="actions">
      <input id={id} name="tag" maxLength={64} value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); }
        }} />
      <button type="button" className="button" disabled={!candidate || tags.length >= 30} onClick={add}>Add tag</button>
    </div>
    {tags.length > 0 && <div className="tags">{tags.map((tag) => <span key={tag}>
      <input type="hidden" name="tag" value={tag} />
      <button type="button" className="badge" aria-label={`Remove tag ${tag}`} onClick={() => setTags(tags.filter((item) => item !== tag))}>{tag} <span aria-hidden="true">×</span></button>
    </span>)}</div>}
    {hint && <small>{hint}</small>}
  </div>;
}
export function Table({
  label,
  columns,
  children,
}: {
  label: string;
  columns: string[];
  children: ReactNode;
}) {
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={label}>
      <table>
        <caption className="sr-only">{label}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
export function Pager({
  index,
  canNext,
  previous,
  next,
  loading,
}: {
  index: number;
  canNext: boolean;
  previous: () => void;
  next: () => void;
  loading: boolean;
}) {
  return (
    <nav className="pager" aria-label="Pagination">
      <span>Page {index}</span>
      <div className="actions">
        <button
          className="button small"
          disabled={index === 1 || loading}
          onClick={previous}
        >
          Previous
        </button>
        <button
          className="button small"
          disabled={!canNext || loading}
          onClick={next}
        >
          Next
        </button>
      </div>
    </nav>
  );
}
export function Dialog({
  title,
  onClose,
  busy = false,
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="dialog-heading">
        <h2 id={id}>{title}</h2>
        <button
          className="icon-button"
          type="button"
          aria-label="Close dialog"
          disabled={busy}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function Confirm({
  title,
  description,
  label,
  onClose,
  onConfirm,
  danger = true,
}: {
  title: string;
  description: string;
  label: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  danger?: boolean;
}) {
  const { run, busy, error } = useMutation();
  return (
    <Dialog title={title} onClose={onClose} busy={busy}>
      <p className="muted">{description}</p>
      <Alert>{error}</Alert>
      <div className="dialog-actions">
        <button className="button" disabled={busy} onClick={onClose}>
          Keep unchanged
        </button>
        <button
          className={`button ${danger ? "danger" : "primary"}`}
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await onConfirm();
              onClose();
            }, `${label} successful.`)
          }
        >
          {busy ? "Working…" : label}
        </button>
      </div>
    </Dialog>
  );
}
export function Stat({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail?: string;
}) {
  return (
    <article className="stat">
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </article>
  );
}
export function filterText(needle: string, ...values: Array<string | null>) {
  const search = needle.trim().toLowerCase();
  return values.some((value) => value?.toLowerCase().includes(search));
}
export const formatNumber = (value: number) => value.toLocaleString();
export const formatTime = (value: string) =>
  new Date(value).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
