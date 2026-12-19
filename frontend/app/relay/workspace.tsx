"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  ApiError,
  action,
  data,
  isProfile,
  isObject,
  messageOf,
  sessionExpiredEvent,
} from "./api";
import type { Profile, Role } from "./api";
import { Keys, Operator } from "./admin";
import { CampaignDetail, Campaigns, Dashboard, OpenMonitor } from "./campaigns";
import { Contacts } from "./contacts";
import { Templates } from "./templates";
import { Alert, Badge, Field, Skeleton, Toasts, useMutation } from "./ui";

type Section =
  | "dashboard"
  | "contacts"
  | "templates"
  | "campaigns"
  | "monitor"
  | "keys"
  | "operations";
type Session =
  | { state: "loading" | "signed-out"; notice?: string }
  | { state: "active"; profile: Profile };
const roleName: Record<Role, string> = {
  org_admin: "Org Admin",
  org_member: "Org Member",
  platform_operator: "Platform Operator",
};
const links: Array<{ id: Section; label: string; symbol: string }> = [
  { id: "dashboard", label: "Overview", symbol: "◫" },
  { id: "contacts", label: "Contacts", symbol: "▤" },
  { id: "templates", label: "Templates", symbol: "▧" },
  { id: "campaigns", label: "Campaigns", symbol: "↗" },
  { id: "monitor", label: "Live monitor", symbol: "⌁" },
  { id: "keys", label: "API keys", symbol: "◇" },
  { id: "operations", label: "Operations", symbol: "◉" },
];

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span>Relay</span>
    </div>
  );
}

export function RelayWorkspace({
  initialSection = "dashboard",
}: {
  initialSection?: Section;
}) {
  return (
    <Toasts>
      <SessionGate initialSection={initialSection} />
    </Toasts>
  );
}

function SessionGate({ initialSection }: { initialSection: Section }) {
  const [session, setSession] = useState<Session>({ state: "loading" });
  useEffect(() => {
    const abort = new AbortController();
    const expired = () =>
      setSession({
        state: "signed-out",
        notice: "Your session expired. Sign in again to continue.",
      });
    window.addEventListener(sessionExpiredEvent, expired);
    void data("/auth/me", isProfile, { signal: abort.signal }).then(
      (profile) => {
        if (!abort.signal.aborted) setSession({ state: "active", profile });
      },
      (error: unknown) => {
        if (abort.signal.aborted) return;
        setSession({
          state: "signed-out",
          notice:
            error instanceof ApiError && error.status === 401
              ? undefined
              : messageOf(error),
        });
      },
    );
    return () => {
      abort.abort();
      window.removeEventListener(sessionExpiredEvent, expired);
    };
  }, []);
  if (session.state === "loading")
    return (
      <main className="loading-page">
        <Brand />
        <Skeleton rows={3} />
      </main>
    );
  if (session.state !== "active")
    return (
      <Login
        notice={session.notice}
        onLogin={(profile) => setSession({ state: "active", profile })}
      />
    );
  // A session boundary unmounts screens, in-flight reads, streams and raw-key display.
  return (
    <Workspace
      key={`${session.profile.organisation.id}:${session.profile.userId}`}
      profile={session.profile}
      initialSection={initialSection}
      onLogout={() => setSession({ state: "signed-out" })}
    />
  );
}

function Login({
  notice,
  onLogin,
}: {
  notice?: string;
  onLogin: (profile: Profile) => void;
}) {
  const { run, busy, error } = useMutation();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [fields, setFields] = useState({ organisationSlug: "", email: "", password: "" });
  const [demos, setDemos] = useState<DemoAccount[]>([]);

  useEffect(() => {
    const abort = new AbortController();
    // The server returns these published credentials only in explicit demo mode.
    void data("/auth/demo", isDemoList, { signal: abort.signal }).then(
      (accounts) => { if (!abort.signal.aborted) setDemos(accounts); },
      () => undefined,
    );
    return () => abort.abort();
  }, []);

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(async () => {
      const organisationSlug = String(fields.get("organisationSlug") ?? "")
        .trim()
        .toLowerCase();
      const email = String(fields.get("email") ?? "").trim();
      const password = String(fields.get("password") ?? "");
      const organisationName = String(fields.get("organisationName") ?? "").trim();
      if (!organisationSlug || !email || !password)
        throw new Error("Enter your organisation, email, and password.");
      onLogin(
        await data(mode === "register" ? "/auth/register" : "/auth/login", isProfile, {
          method: "POST",
          body: { organisationSlug, email, password, ...(mode === "register" && { organisationName }) },
        }),
      );
    });
  }
  return (
    <main className="login-page">
      <div className="login-card">
        <Brand />
        <header>
          <h1>{mode === "login" ? "Sign in to Relay" : "Create your workspace"}</h1>
          <p>{mode === "login" ? "Access your organisation’s notification workspace." : "Start with a private Starter organisation. You’ll be its first admin."}</p>
        </header>
        <div className="login-switch" aria-label="Account options">
          <button type="button" className="button" aria-pressed={mode === "login"} disabled={busy} onClick={() => setMode("login")}>Sign In</button>
          <button type="button" className="button" aria-pressed={mode === "register"} disabled={busy} onClick={() => {
            setFields({ organisationSlug: "", email: "", password: "" });
            setMode("register");
          }}>Sign Up</button>
        </div>
        <Alert>{error || notice}</Alert>
        <form className="form-stack" onSubmit={signIn}>
          {mode === "register" && <Field label="Organisation name"><input name="organisationName" required maxLength={120} /></Field>}
          <Field label="Organisation slug">
            <input
              name="organisationSlug"
              required
              maxLength={80}
              autoCapitalize="none"
              spellCheck={false}
              pattern="[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*"
              value={fields.organisationSlug}
              onChange={(event) => setFields({ ...fields, organisationSlug: event.target.value })}
            />
          </Field>
          <Field label="Email address">
            <input
              name="email"
              type="email"
              required
              maxLength={254}
              autoComplete="username"
              value={fields.email}
              onChange={(event) => setFields({ ...fields, email: event.target.value })}
            />
          </Field>
          <Field label="Password">
            <input
              name="password"
              type="password"
              required
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={mode === "register" ? 12 : undefined}
              maxLength={72}
              value={fields.password}
              onChange={(event) => setFields({ ...fields, password: event.target.value })}
            />
          </Field>
          <button className="button primary login-submit" disabled={busy}>
            {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create Starter workspace"}
          </button>
        </form>
        {mode === "login" && demos.length > 0 && <section className="demo-access" aria-labelledby="demo-access-title">
          <h2 id="demo-access-title">Try the demo</h2>
          <p>Choose a role to fill the sign-in form.</p>
          <div className="demo-cards">{demos.map((account) => <button type="button" className="demo-card" key={account.role} disabled={busy}
            onClick={() => setFields({ organisationSlug: account.organisationSlug, email: account.email, password: account.password })}>
            <strong>{account.role === "org_admin" ? "Admin" : account.role === "org_member" ? "Member" : "Platform Operator"}</strong>
            <small>{account.email}</small>
          </button>)}</div>
        </section>}
      </div>
      <aside className="login-art" aria-hidden="true">
        <div className="signal-orbit">
          <i />
          <i />
          <i />
          <span className="brand-mark">
            <i />
            <i />
            <i />
          </span>
        </div>
      </aside>
    </main>
  );
}

type DemoAccount = { role: Role; organisationSlug: string; email: string; password: string };
function isDemoList(value: unknown): value is DemoAccount[] {
  return Array.isArray(value) && value.every((entry: unknown) => isObject(entry) &&
    (entry.role === "org_admin" || entry.role === "org_member" || entry.role === "platform_operator") &&
    typeof entry.organisationSlug === "string" && typeof entry.email === "string" && typeof entry.password === "string");
}

function Workspace({
  profile,
  initialSection,
  onLogout,
}: {
  profile: Profile;
  initialSection: Section;
  onLogout: () => void;
}) {
  const admin = profile.role === "org_admin";
  const operator = profile.role === "platform_operator";
  const [section, setSection] = useState<Section>(
    operator ? "operations" : initialSection,
  );
  const [campaignId, setCampaignId] = useState("");
  const logout = useMutation();
  const allowed = links.filter((link) =>
    operator
      ? link.id === "operations"
      : link.id !== "operations" && (link.id !== "keys" || admin),
  );
  const openSection = (next: Section) => {
    setCampaignId("");
    setSection(next);
  };
  const openCampaign = (id: string) => {
    setSection("campaigns");
    setCampaignId(id);
  };
  return (
    <div className="workspace">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <aside className="sidebar">
        <Brand />
        <div className="tenant-context">
          <span className="tenant-avatar" aria-hidden="true">
            {profile.organisation.name.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <strong>
              {operator ? "Platform workspace" : profile.organisation.name}
            </strong>
            <small>{roleName[profile.role]}</small>
          </div>
        </div>
        <nav aria-label="Workspace" className="workspace-nav">
          {allowed.map((link) => (
            <button
              key={link.id}
              className={section === link.id ? "nav-link selected" : "nav-link"}
              aria-current={section === link.id ? "page" : undefined}
              onClick={() => openSection(link.id)}
            >
              <span aria-hidden="true">{link.symbol}</span>
              {link.label}
            </button>
          ))}
        </nav>
      </aside>
      <div className="workspace-body">
        <div className="topbar">
          <div className="crumb">
            <span>Workspace</span>
            <span aria-hidden="true">/</span>
            <strong>
              {allowed.find((link) => link.id === section)?.label}
            </strong>
          </div>
          <div className="actions">
            {!operator && (
              <Badge tone="blue">
                {profile.organisation.plan === "growth" ? "Growth" : "Starter"}
              </Badge>
            )}
            <button
              className="button small"
              disabled={logout.busy}
              onClick={() =>
                void logout.run(async () => {
                  await action("/auth/logout", "POST");
                  onLogout();
                }, "Signed out.")
              }
            >
              {logout.busy ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </div>
        <main id="main-content" className="workspace-content" tabIndex={-1}>
          <Alert>{logout.error}</Alert>
          {operator ? (
            <Operator />
          ) : (
            <>
              {section === "dashboard" && (
                <Dashboard
                  profile={profile}
                  openCampaign={openCampaign}
                  openCampaigns={() => openSection("campaigns")}
                />
              )}
              {section === "contacts" && <Contacts />}
              {section === "templates" && <Templates />}
              {section === "campaigns" &&
                (campaignId ? (
                  <CampaignDetail
                    key={campaignId}
                    id={campaignId}
                    admin={admin}
                    back={() => setCampaignId("")}
                  />
                ) : (
                  <Campaigns admin={admin} openCampaign={openCampaign} />
                ))}
              {section === "monitor" && (
                <OpenMonitor openCampaign={openCampaign} />
              )}
              {section === "keys" && admin && <Keys />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
