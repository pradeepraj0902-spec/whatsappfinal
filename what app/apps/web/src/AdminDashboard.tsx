import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Bell,
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  CircleHelp,
  Eye,
  FileText,
  Filter,
  LayoutDashboard,
  Link2,
  LogOut,
  MessageCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  UsersRound,
  X
} from "lucide-react";
import "./admin-dashboard.css";

const HtmlTemplateStudio = lazy(() => import("./HtmlTemplateStudio.js"));

type Props = {
  user: { id: string; email: string; role: "ADMIN" };
  csrfToken: string;
  onLogout: () => void;
};

type AdminStats = {
  totalUsers: number;
  scannerLimit: number;
  scannerCapacity: number;
  assignedScanners: number;
  availableScanners: number;
  pendingUsers: number;
  totalAccounts: number;
  connectedAccounts: number;
  activeAccounts: number;
  nonActiveAccounts: number;
  messagesSent: number;
  messagesReceived: number;
  scannerCapacityRequest?: {
    requestedCapacity: number;
    status: "PENDING" | "APPROVED" | "REJECTED";
    createdAt: string;
    reviewedAt: string | null;
  } | null;
};

type TeamUser = {
  id: string;
  email: string;
  displayName: string | null;
  phoneNumber: string | null;
  isActive: boolean;
  scannerLimit: number;
  assignedScanners: number;
  createdAt: string;
};

type AccountStatus = "NOT_CONFIGURED" | "CONNECTING" | "CONNECTED" | "DISCONNECTED" | "SESSION_EXPIRED" | "ERROR";
type ManagedWhatsAppAccount = {
  id: string;
  accountType: string;
  status: AccountStatus;
  phoneNumber: string | null;
  profileName: string | null;
  createdAt: string;
  connectedAt: string | null;
  disconnectedAt: string | null;
  owner: {
    id: string;
    email: string;
    displayName: string | null;
    phoneNumber: string | null;
    isActive: boolean;
  };
};
type AccountPage = { accounts: ManagedWhatsAppAccount[]; nextCursor: string | null };
type QuickReplyTemplate = { id: string; name: string; body: string; createdAt: string; updatedAt: string };
type AuditLog = {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  createdAt: string;
  user: { email: string } | null;
};
type AdminView = "dashboard" | "templates" | "logs";
type TemplateMode = "quick-reply" | "html";

async function responseJson<T>(response: Response): Promise<T & { error?: { message?: string } }> {
  return await response.json() as T & { error?: { message?: string } };
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
}

function statusLabel(status: string): string {
  return status.toLowerCase().replaceAll("_", " ");
}

export default function AdminDashboard({ user, csrfToken, onLogout }: Props) {
  const [view, setView] = useState<AdminView>("dashboard");
  const [templateMode, setTemplateMode] = useState<TemplateMode>("quick-reply");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [teamUsers, setTeamUsers] = useState<TeamUser[]>([]);
  const [accounts, setAccounts] = useState<ManagedWhatsAppAccount[]>([]);
  const [accountCursor, setAccountCursor] = useState<string | null>(null);
  const [accountSearchInput, setAccountSearchInput] = useState("");
  const [accountSearch, setAccountSearch] = useState("");
  const [accountStatusFilter, setAccountStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");
  const [selectedAccount, setSelectedAccount] = useState<ManagedWhatsAppAccount | null>(null);
  const [resetUserId, setResetUserId] = useState("");
  const [scannerCapacityInput, setScannerCapacityInput] = useState("0");
  const [templates, setTemplates] = useState<QuickReplyTemplate[]>([]);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState("");
  const [templateBody, setTemplateBody] = useState("");
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [loadingMoreAccounts, setLoadingMoreAccounts] = useState(false);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);

  const resetUser = teamUsers.find((teamUser) => teamUser.id === resetUserId);
  const searchTerm = accountSearchInput.trim().toLocaleLowerCase();
  const matchesSearch = (...values: Array<string | null | undefined>) =>
    !searchTerm || values.some((value) => value?.toLocaleLowerCase().includes(searchTerm));
  const filteredTeamUsers = teamUsers.filter((teamUser) =>
    matchesSearch(teamUser.displayName, teamUser.email, teamUser.phoneNumber)
  );
  const filteredAccounts = accounts.filter((account) =>
    matchesSearch(
      account.id,
      account.accountType,
      account.status,
      account.phoneNumber,
      account.profileName,
      account.owner.displayName,
      account.owner.email
    )
  );
  const filteredTemplates = templates.filter((template) => matchesSearch(template.name, template.body));
  const filteredAuditLogs = auditLogs.filter((log) =>
    matchesSearch(log.action, log.targetType, log.targetId, log.user?.email, JSON.stringify(log.metadata))
  );

  const loadDashboard = useCallback(async () => {
    setError(null);
    const [statsResponse, usersResponse] = await Promise.all([
      fetch("/api/admin/dashboard"),
      fetch("/api/admin/users")
    ]);
    const statsResult = await responseJson<AdminStats>(statsResponse);
    const usersResult = await responseJson<{ users?: TeamUser[] }>(usersResponse);
    if (!statsResponse.ok) throw new Error(statsResult.error?.message ?? "Could not load Admin dashboard data.");
    if (!usersResponse.ok) throw new Error(usersResult.error?.message ?? "Could not load company Users.");
    const nextUsers = usersResult.users ?? [];
    setStats(statsResult);
    setScannerCapacityInput(String(statsResult.scannerCapacity));
    setTeamUsers(nextUsers);
    setResetUserId((current) => nextUsers.some((teamUser) => teamUser.id === current) ? current : nextUsers[0]?.id ?? "");
  }, []);

  const accountQuery = useCallback((cursor?: string | null) => {
    const query = new URLSearchParams({ limit: "50" });
    if (accountSearch) query.set("q", accountSearch);
    if (accountStatusFilter !== "ALL") query.set("status", accountStatusFilter);
    if (cursor) query.set("cursor", cursor);
    return query.toString();
  }, [accountSearch, accountStatusFilter]);

  const loadAccountPage = useCallback(async (cursor?: string | null, append = false) => {
    const response = await fetch(`/api/admin/accounts?${accountQuery(cursor)}`);
    const result = await responseJson<AccountPage>(response);
    if (!response.ok) throw new Error(result.error?.message ?? "Could not load WhatsApp account details.");
    setAccounts((current) => append ? [...current, ...(result.accounts ?? [])] : result.accounts ?? []);
    setAccountCursor(result.nextCursor);
  }, [accountQuery]);

  const loadTemplates = useCallback(async () => {
    const response = await fetch("/api/admin/templates");
    const result = await responseJson<{ templates?: QuickReplyTemplate[] }>(response);
    if (!response.ok) throw new Error(result.error?.message ?? "Could not load company templates.");
    setTemplates(result.templates ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void loadDashboard()
      .catch((loadError: unknown) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Could not load Admin dashboard data.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [loadDashboard]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setAccountSearch(accountSearchInput.trim()), 250);
    return () => window.clearTimeout(timeout);
  }, [accountSearchInput]);

  useEffect(() => {
    if (view !== "dashboard") return;
    let cancelled = false;
    setAccountsLoading(true);
    setError(null);
    void loadAccountPage()
      .catch((loadError: unknown) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Could not load account details.");
      })
      .finally(() => {
        if (!cancelled) setAccountsLoading(false);
      });
    return () => { cancelled = true; };
  }, [loadAccountPage, view]);

  useEffect(() => {
    if (view !== "templates") return;
    let cancelled = false;
    setTemplatesLoading(true);
    setError(null);
    void loadTemplates()
      .catch((loadError: unknown) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Could not load company templates.");
      })
      .finally(() => {
        if (!cancelled) setTemplatesLoading(false);
      });
    return () => { cancelled = true; };
  }, [loadTemplates, view]);

  useEffect(() => {
    if (view !== "logs") return;
    let cancelled = false;
    setLogsLoading(true);
    setError(null);
    async function fetchLogs() {
      try {
        const response = await fetch("/api/admin/audit-logs?limit=50");
        const result = await responseJson<{ logs?: AuditLog[] }>(response);
        if (!response.ok) throw new Error(result.error?.message ?? "Could not load company activity.");
        if (!cancelled) setAuditLogs(result.logs ?? []);
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Could not load company activity.");
      } finally {
        if (!cancelled) setLogsLoading(false);
      }
    }
    void fetchLogs();
    return () => { cancelled = true; };
  }, [view]);

  async function saveScannerCapacity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const scannerCapacity = Number(formData.get("scannerCapacity"));
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const requestingApproval = Boolean(stats && scannerCapacity > stats.scannerLimit);
      const response = await fetch(requestingApproval
        ? "/api/admin/scanner-capacity-requests"
        : "/api/admin/scanner-capacity", {
        method: requestingApproval ? "POST" : "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ scannerCapacity })
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not save scanner capacity.");
      setNotice(requestingApproval
        ? `Your request for ${scannerCapacity} scanner slots was sent to Super Admin for approval.`
        : `Scanner capacity set to ${scannerCapacity}.`);
      await loadDashboard();
    } catch (capacityError) {
      setError(capacityError instanceof Error ? capacityError.message : "Could not save scanner capacity.");
    } finally {
      setBusy(false);
    }
  }

  async function createTeamMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({
          displayName: data.get("displayName"),
          email: data.get("email"),
          phoneNumber: data.get("phoneNumber"),
          password: data.get("password")
        })
      });
      const result = await responseJson<{ user?: TeamUser; error?: { message?: string } }>(response);
      if (!response.ok || !result.user) throw new Error(result.error?.message ?? "Could not add the User.");
      form.reset();
      await loadDashboard();
      setResetUserId(result.user.id);
      setNotice(result.user.scannerLimit > 0
        ? `${result.user.displayName || result.user.email} was added and assigned a scanner slot.`
        : `${result.user.displayName || result.user.email} was added and placed in the scanner queue.`);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Could not add the User.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeScannerSlot(teamUser: TeamUser) {
    if (!window.confirm(`Release one scanner slot assigned to ${teamUser.displayName || teamUser.email}?`)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/users/${teamUser.id}/revoke-scanner-slot`, {
        method: "POST",
        headers: { "x-csrf-token": csrfToken }
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not release the scanner slot.");
      setNotice(`One scanner slot was released from ${teamUser.displayName || teamUser.email}.`);
      await loadDashboard();
    } catch (allocationError) {
      setError(allocationError instanceof Error ? allocationError.message : "Could not release the scanner slot.");
    } finally {
      setBusy(false);
    }
  }

  async function resetUserPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resetUser) {
      setError("Select a User before resetting a password.");
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("newPassword") ?? "");
    const confirmPassword = String(data.get("confirmPassword") ?? "");
    if (password !== confirmPassword) {
      setError("The new password and confirmation do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/users/${resetUser.id}/reset-password`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ password })
      });
      if (!response.ok) {
        const result = await responseJson<{ error?: { message?: string } }>(response);
        throw new Error(result.error?.message ?? "Could not reset the User password.");
      }
      form.reset();
      setNotice(`Password reset for ${resetUser.displayName || resetUser.email}. Their existing sessions have been revoked.`);
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : "Could not reset the User password.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleUserStatus(teamUser: TeamUser) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/users/${teamUser.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ isActive: !teamUser.isActive })
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not update User status.");
      setNotice(`${teamUser.displayName || teamUser.email} ${teamUser.isActive ? "deactivated" : "activated"}.`);
      await loadDashboard();
    } catch (statusError) {
      setError(statusError instanceof Error ? statusError.message : "Could not update User status.");
    } finally {
      setBusy(false);
    }
  }

  async function loadMoreAccounts() {
    if (!accountCursor || loadingMoreAccounts) return;
    setLoadingMoreAccounts(true);
    setError(null);
    try {
      await loadAccountPage(accountCursor, true);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load more accounts.");
    } finally {
      setLoadingMoreAccounts(false);
    }
  }

  function resetTemplateForm() {
    setEditingTemplateId(null);
    setTemplateName("");
    setTemplateBody("");
  }

  async function saveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/templates${editingTemplateId ? `/${editingTemplateId}` : ""}`, {
        method: editingTemplateId ? "PATCH" : "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ name: templateName, body: templateBody })
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not save quick reply.");
      const wasEditing = Boolean(editingTemplateId);
      resetTemplateForm();
      setNotice(wasEditing ? "Quick reply updated." : "Quick reply added to your company.");
      await loadTemplates();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save quick reply.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteTemplate(template: QuickReplyTemplate) {
    if (!window.confirm(`Delete "${template.name}" for your company?`)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/templates/${template.id}`, {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken }
      });
      if (!response.ok) {
        const result = await responseJson<{ error?: { message?: string } }>(response);
        throw new Error(result.error?.message ?? "Could not delete quick reply.");
      }
      if (editingTemplateId === template.id) resetTemplateForm();
      setNotice("Quick reply deleted.");
      await loadTemplates();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete quick reply.");
    } finally {
      setBusy(false);
    }
  }

  const statsCards = [
    { label: "Total slots", value: stats?.scannerCapacity, tone: "blue", Icon: Building2 },
    { label: "Available", value: stats?.availableScanners, tone: "green", Icon: Check },
    { label: "Assigned", value: stats?.assignedScanners, tone: "purple", Icon: UsersRound },
    { label: "Waiting for a slot", value: stats?.pendingUsers, tone: "amber", Icon: RotateCcw },
    { label: "Connected", value: stats?.connectedAccounts, tone: "amber", Icon: Link2 }
  ];

  return (
    <div className="admin-app">
      <aside className="admin-rail" aria-label="Admin navigation">
        <div className="admin-brand-lockup">
          <div className="admin-logo"><MessageCircle size={21} fill="currentColor" /></div>
          <div className="admin-brand-copy"><strong>Relay</strong><span>Business Messaging</span></div>
        </div>
        <div className="admin-rail-divider" />
        <nav className="admin-rail-nav" aria-label="Workspace pages">
          <button className={`admin-rail-button${view === "dashboard" ? " active" : ""}`} type="button" aria-label="Dashboard" title="Dashboard" onClick={() => setView("dashboard")}><LayoutDashboard size={19} /><span>Dashboard</span></button>
          <button className={`admin-rail-button${view === "templates" ? " active" : ""}`} type="button" aria-label="Message templates" title="Message templates" onClick={() => setView("templates")}><FileText size={19} /><span>Message Templates</span></button>
          <button className={`admin-rail-button${view === "logs" ? " active" : ""}`} type="button" aria-label="Activity logs" title="Activity logs" onClick={() => setView("logs")}><ShieldCheck size={19} /><span>Activity Logs</span></button>
        </nav>
        <div className="admin-rail-bottom">
          <button className="admin-rail-button" type="button" aria-label="Help" title="Help"><CircleHelp size={18} /><span>Help &amp; Support</span></button>
          <button className="admin-rail-button" type="button" aria-label="Settings" title="Settings"><Settings size={18} /><span>Settings</span></button>
          <div className="admin-sidebar-profile">
            <span className="admin-avatar">{user.email.slice(0, 1).toUpperCase()}</span>
            <span className="admin-sidebar-user">{user.email}</span>
          </div>
        </div>
      </aside>

      <div className="admin-main">
        <header className="admin-topbar">
          <div className="admin-workspace-switch">
            <button type="button" aria-label="Workspace menu"><span className="admin-workspace-dot" />My workspace <ChevronDown size={14} /></button>
          </div>
          <label className="admin-global-search">
            <Search size={16} aria-hidden="true" />
            <span className="admin-sr-only">Search workspace</span>
            <input
              type="search"
              value={accountSearchInput}
              onChange={(event) => setAccountSearchInput(event.target.value)}
              placeholder="Search anything..."
            />
          </label>
          <div className="admin-topbar-actions">
            <span className="admin-private-label"><ShieldCheck size={15} />Private workspace</span>
            <button className="admin-bell" type="button" aria-label="Notifications"><Bell size={18} /><i /></button>
            <span className="admin-topbar-email">{user.email}</span>
            <button className="admin-logout" type="button" onClick={onLogout}><LogOut size={15} />Sign out</button>
          </div>
        </header>

        <main className="admin-content">
          {view === "dashboard" ? (
            <>
              <section className="admin-page-heading" id="admin-dashboard-top">
                <div className="admin-title-mark"><MessageCircle size={27} fill="currentColor" /></div>
                <div>
                  <p className="admin-eyebrow">ADMIN WORKSPACE</p>
                  <h1>WhatsApp Account Management</h1>
                  <p>Manage your team, scanner capacity, and WhatsApp account connections.</p>
                </div>
                <span className="admin-date"><CalendarDays size={15} />{formatDate(new Date().toISOString())}</span>
              </section>

              <section className="admin-stats-grid" id="admin-stats" aria-label="Scanner and account statistics">
                {statsCards.map(({ label, value, tone, Icon }) => (
                  <article className={`admin-stat-card ${tone}`} key={label}>
                    <span className="admin-stat-icon"><Icon size={20} /></span>
                    <div className="admin-stat-copy">
                      <span>{label}</span>
                      <strong>{loading ? "—" : value ?? 0}</strong>
                    </div>
                    {label === "Available" && <small>within scanner pool</small>}
                  </article>
                ))}
              </section>

              <section className="admin-action-grid">
                <form className="admin-panel admin-allocation-panel" id="admin-scanner-capacity" onSubmit={(event) => void saveScannerCapacity(event)}>
                  <div className="admin-panel-heading">
                    <span className="admin-panel-icon lime"><Filter size={18} /></span>
                    <div><h2>Set scanner capacity</h2><p>Set your pool or request a higher limit from Super Admin.</p></div>
                  </div>
                  <div className="admin-allocation-row">
                    <div>
                      <label htmlFor="scanner-capacity">Total scanner slots</label>
                      <input
                        id="scanner-capacity"
                        name="scannerCapacity"
                        type="number"
                        min={0}
                        step={1}
                        value={scannerCapacityInput}
                        onChange={(event) => setScannerCapacityInput(event.target.value)}
                        disabled={!stats || busy}
                        required
                      />
                    </div>
                    <button className="admin-primary-button" type="submit" disabled={!stats || busy}>
                      {busy ? "Saving…" : stats && Number(scannerCapacityInput) > stats.scannerLimit ? "Request approval" : "Save capacity"}
                    </button>
                  </div>
                  <p className={`admin-note ${stats?.scannerLimit === 0 ? "admin-capacity-blocked" : ""}`} role={stats?.scannerLimit === 0 ? "status" : undefined}>
                    {stats?.scannerLimit === 0
                      ? "Your current Admin limit is 0. Saving a higher value will send a scanner-capacity request to Super Admin."
                      : `You can set a pool up to your current limit of ${stats?.scannerLimit ?? 0}. Larger values are sent to Super Admin for approval. ${stats?.assignedScanners ?? 0} slots are already reserved for Users.`}
                  </p>
                  {stats?.scannerCapacityRequest && (
                    <p className="admin-note" role="status">
                      Latest request: {stats.scannerCapacityRequest.requestedCapacity} slots — {statusLabel(stats.scannerCapacityRequest.status)}.
                    </p>
                  )}
                </form>

                <form className="admin-panel admin-member-panel" onSubmit={(event) => void createTeamMember(event)}>
                  <div className="admin-panel-heading">
                    <span className="admin-panel-icon green"><UsersRound size={18} /></span>
                    <div><h2>Add team member</h2><p>Create a User login for your company.</p></div>
                  </div>
                  <div className="admin-member-fields">
                    <label>Name<input name="displayName" type="text" required maxLength={100} placeholder="Enter name" /></label>
                    <label>Email / Login<input name="email" type="email" required maxLength={254} placeholder="Enter email" /></label>
                    <label>Mobile number <span>(optional)</span><input name="phoneNumber" type="tel" inputMode="tel" placeholder="+15551234567" pattern="\\+?[1-9][0-9]{6,14}" title="Enter a valid international phone number." /></label>
                    <label>Temporary password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required placeholder="At least 12 characters" /></label>
                  </div>
                  <button className="admin-primary-button admin-member-submit" type="submit" disabled={busy}>
                    {busy ? "Adding…" : "Add User"}
                  </button>
                  <p className="admin-note">Users can always be created. A free slot is assigned automatically; otherwise the User waits in FIFO order.</p>
                </form>
              </section>

              <section className="admin-secondary-grid">
                <form className="admin-panel admin-reset-panel" onSubmit={(event) => void resetUserPassword(event)}>
                  <div className="admin-panel-heading">
                    <span className="admin-panel-icon mint"><ShieldCheck size={18} /></span>
                    <div><h2>Reset password</h2><p>Set a new sign-in password for a User in your company.</p></div>
                  </div>
                  <label htmlFor="reset-user">Select User</label>
                  <select id="reset-user" value={resetUserId} onChange={(event) => setResetUserId(event.target.value)} disabled={teamUsers.length === 0 || busy}>
                    {teamUsers.length === 0
                      ? <option value="">No Users available</option>
                      : teamUsers.map((teamUser) => <option key={teamUser.id} value={teamUser.id}>{teamUser.displayName || teamUser.email} · {teamUser.email}</option>)}
                  </select>
                  <div className="admin-reset-fields">
                    <label>New password<input name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} placeholder="Enter new password" /></label>
                    <label>Confirm password<input name="confirmPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} placeholder="Confirm password" /></label>
                    <button className="admin-primary-button" type="submit" disabled={!resetUser || busy}>{busy ? "Resetting…" : "Reset password"}</button>
                  </div>
                  <p className="admin-note">The User will need to sign in again on all devices.</p>
                </form>

                <section className="admin-panel admin-quick-actions">
                  <div className="admin-panel-heading">
                    <span className="admin-panel-icon aqua"><RefreshCw size={17} /></span>
                    <div><h2>Quick actions</h2><p>Jump to common Admin tasks.</p></div>
                  </div>
                  <button type="button" onClick={() => document.getElementById("admin-stats")?.scrollIntoView({ behavior: "smooth" })}>
                    <span><LayoutDashboard size={15} />View reports</span><ChevronDown size={15} className="admin-action-chevron" />
                  </button>
                  <button type="button" onClick={() => document.getElementById("admin-accounts")?.scrollIntoView({ behavior: "smooth" })}>
                    <span><Link2 size={15} />Manage connections</span><ChevronDown size={15} className="admin-action-chevron" />
                  </button>
                  <button type="button" onClick={() => setView("logs")}>
                    <span><ShieldCheck size={15} />View activity logs</span><ChevronDown size={15} className="admin-action-chevron" />
                  </button>
                  <button type="button" onClick={() => setView("templates")}>
                    <span><FileText size={15} />Quick reply templates</span><ChevronDown size={15} className="admin-action-chevron" />
                  </button>
                </section>
              </section>

              <section className="admin-panel admin-team-panel">
                <div className="admin-table-heading">
                  <div><h2>Team members</h2><p>Scanner allocations and account ownership for your company.</p></div>
                  <span className="admin-count-badge">{filteredTeamUsers.length} users</span>
                </div>
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead><tr><th>Name / Email</th><th>Mobile</th><th>Scanner slots</th><th>WhatsApp accounts</th><th>Status</th><th>Action</th></tr></thead>
                    <tbody>
                      {filteredTeamUsers.map((teamUser) => (
                        <tr key={teamUser.id}>
                          <td><strong>{teamUser.displayName || teamUser.email}</strong><small>{teamUser.email}</small></td>
                          <td>{teamUser.phoneNumber || "—"}</td>
                          <td>{teamUser.scannerLimit > 0 ? teamUser.scannerLimit : "Waiting"}</td>
                          <td>{teamUser.assignedScanners}</td>
                          <td><span className={`admin-status-pill ${teamUser.isActive ? "active" : "inactive"}`}>{teamUser.isActive ? "Active" : "Inactive"}</span></td>
                          <td>
                            <button className="admin-table-action" type="button" disabled={busy} onClick={() => void toggleUserStatus(teamUser)}>{teamUser.isActive ? "Deactivate" : "Activate"}</button>
                            {teamUser.scannerLimit > 0 && <button className="admin-table-action" type="button" disabled={busy} onClick={() => void revokeScannerSlot(teamUser)}>Revoke slot</button>}
                          </td>
                        </tr>
                      ))}
                      {!loading && filteredTeamUsers.length === 0 && <tr><td colSpan={6} className="admin-empty-cell">{searchTerm ? "No team members match your search." : "No team members yet. Add your first User above."}</td></tr>}
                      {loading && <tr><td colSpan={6} className="admin-empty-cell">Loading team members…</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="admin-panel admin-accounts-panel" id="admin-accounts">
                <div className="admin-table-heading admin-account-heading">
                  <div><h2>WhatsApp accounts</h2><p>View account slots and connection status for Users in your company.</p></div>
                  <span className="admin-count-badge">{filteredAccounts.length}{accountCursor && !searchTerm ? "+" : ""} accounts</span>
                </div>
                <div className="admin-table-tools">
                  <label className="admin-search">
                    <Search size={16} />
                    <span className="admin-sr-only">Search accounts</span>
                    <input type="search" value={accountSearchInput} onChange={(event) => setAccountSearchInput(event.target.value)} placeholder="Search by ID, user, profile, or number…" />
                  </label>
                  <label>
                    <span className="admin-sr-only">Filter by connection</span>
                    <select value={accountStatusFilter} onChange={(event) => setAccountStatusFilter(event.target.value as "ALL" | "ACTIVE" | "INACTIVE")}>
                      <option value="ALL">All connection states</option>
                      <option value="ACTIVE">Connected</option>
                      <option value="INACTIVE">Not connected</option>
                    </select>
                  </label>
                  <button className="admin-refresh-button" type="button" aria-label="Refresh accounts" onClick={() => void loadAccountPage().catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : "Could not refresh accounts."))}>
                    <RefreshCw size={15} />
                  </button>
                </div>
                <div className="admin-table-wrap">
                  <table className="admin-table admin-accounts-table">
                    <thead><tr><th>#</th><th>Account ID</th><th>Assigned User</th><th>WhatsApp profile</th><th>Mobile number</th><th>User status</th><th>Connection</th><th>Actions</th></tr></thead>
                    <tbody>
                      {filteredAccounts.map((account, index) => (
                        <tr key={account.id}>
                          <td>{index + 1}</td>
                          <td><code>{account.id.slice(-8).toUpperCase()}</code></td>
                          <td><strong>{account.owner.displayName || account.owner.email}</strong><small>{account.owner.email}</small></td>
                          <td><span className="admin-profile-cell"><MessageCircle size={15} />{account.profileName || "—"}</span></td>
                          <td>{account.phoneNumber || "—"}</td>
                          <td><span className={`admin-status-pill ${account.owner.isActive ? "active" : "inactive"}`}>{account.owner.isActive ? "Active" : "Inactive"}</span></td>
                          <td><span className={`admin-connection-pill ${account.status === "CONNECTED" ? "connected" : "disconnected"}`}><i />{statusLabel(account.status)}</span></td>
                          <td><button className="admin-icon-action" type="button" aria-label={`View ${account.profileName || account.id} account details`} title="View account details" onClick={() => setSelectedAccount(account)}><Eye size={16} /></button></td>
                        </tr>
                      ))}
                      {!accountsLoading && filteredAccounts.length === 0 && <tr><td colSpan={8} className="admin-empty-cell">No WhatsApp accounts match this search. Users connect accounts from their workspace.</td></tr>}
                      {accountsLoading && <tr><td colSpan={8} className="admin-empty-cell">Loading WhatsApp accounts…</td></tr>}
                    </tbody>
                  </table>
                </div>
                {accountCursor && <button className="admin-load-more" type="button" disabled={loadingMoreAccounts} onClick={() => void loadMoreAccounts()}>{loadingMoreAccounts ? "Loading…" : "Load more accounts"}</button>}
              </section>
            </>
          ) : view === "templates" ? (
            <section className="admin-subpage admin-template-page">
              <div className="admin-template-page-heading">
                <div className="admin-page-heading">
                  <div className="admin-title-mark"><Send size={25} /></div>
                  <div>
                    <p className="admin-eyebrow">COMPANY MESSAGING</p>
                    <h1>Message Templates</h1>
                    <p>Manage company quick replies and standalone HTML templates.</p>
                  </div>
                </div>
                {templateMode === "quick-reply" && <button className="admin-primary-button" type="button" disabled={busy} onClick={resetTemplateForm}><Plus size={16} />New Quick Reply</button>}
              </div>
              <div className="admin-template-tabbar" role="tablist" aria-label="Template type">
                <button className={`admin-template-tab${templateMode === "quick-reply" ? " active" : ""}`} type="button" role="tab" aria-selected={templateMode === "quick-reply"} onClick={() => setTemplateMode("quick-reply")}><MessageCircle size={15} />Company Quick Reply</button>
                <button className={`admin-template-tab${templateMode === "html" ? " active" : ""}`} type="button" role="tab" aria-selected={templateMode === "html"} onClick={() => setTemplateMode("html")}><FileText size={15} />HTML Template Studio</button>
                <span className="admin-template-tab-note"><ShieldCheck size={14} />Quick replies are shared with active company Users</span>
              </div>
              {templateMode === "html"
                ? <Suspense fallback={<p className="admin-template-empty">Loading HTML Template Studio…</p>}><HtmlTemplateStudio user={user} csrfToken={csrfToken} /></Suspense>
                : <div className="admin-template-grid">
                <form id="admin-template-form" className="admin-panel admin-template-form" onSubmit={(event) => void saveTemplate(event)}>
                  <div className="admin-template-form-heading">
                    <span className="admin-template-heading-icon"><FileText size={19} /></span>
                    <div><h2>{editingTemplateId ? "Edit Template" : "Create Template Manually"}</h2><p>Write a reusable quick reply for your company.</p></div>
                  </div>
                  <label htmlFor="admin-template-name">Template Name <span className="admin-required-mark">*</span></label>
                  <input id="admin-template-name" value={templateName} onChange={(event) => setTemplateName(event.target.value)} maxLength={80} required placeholder="Enter template name" />
                  <div className="admin-template-field-meta"><span>Choose a clear name your team will recognize.</span><span>{templateName.length}/80</span></div>
                  <label htmlFor="admin-template-body">Message Content <span className="admin-required-mark">*</span></label>
                  <textarea id="admin-template-body" value={templateBody} onChange={(event) => setTemplateBody(event.target.value)} maxLength={4096} required rows={8} placeholder="Enter your message content…" />
                  <div className="admin-template-field-meta"><span>Users can review and edit the inserted message before sending.</span><span>{templateBody.length}/4096</span></div>
                  <div className="admin-template-info"><ShieldCheck size={16} /><div><strong>Company quick reply</strong><span>This is a reusable snippet, not a WhatsApp-approved API template. Selecting it inserts text into chat; it never sends automatically.</span></div></div>
                  <div className="admin-template-actions">
                    <button className="admin-secondary-button" type="button" disabled={busy} onClick={resetTemplateForm}><RotateCcw size={14} />Reset</button>
                    <button className="admin-primary-button" type="submit" disabled={busy}><Send size={14} />{busy ? "Saving…" : editingTemplateId ? "Save Changes" : "Create Template"}</button>
                  </div>
                </form>
                <div className="admin-template-side">
                  <section className="admin-panel admin-template-preview">
                    <div className="admin-template-side-heading"><Eye size={18} /><h2>Template Preview</h2></div>
                    <div className="admin-template-chat-preview">
                      <div className="admin-template-bubble">
                        <p>{templateBody || "Your message preview will appear here as you write."}</p>
                        <span>Now <Check size={13} /></span>
                      </div>
                    </div>
                  </section>
                  <section className="admin-panel admin-template-list">
                    <div className="admin-template-side-heading admin-template-list-heading">
                      <div><h2>Available Templates</h2><p>Ready to use in company chats</p></div>
                      <span className="admin-count-badge">{filteredTemplates.length}</span>
                    </div>
                    {templatesLoading
                      ? <p className="admin-template-empty">Loading templates…</p>
                      : filteredTemplates.length === 0
                        ? <p className="admin-template-empty">{searchTerm ? "No templates match your search." : "No templates yet. Create your first template using the form."}</p>
                        : <div className="admin-template-items">
                            {filteredTemplates.map((template, index) => (
                              <article className="admin-template-item" key={template.id}>
                                <span className={`admin-template-item-icon tone-${index % 4}`}><MessageCircle size={17} /></span>
                                <div className="admin-template-item-copy">
                                  <strong>{template.name}</strong>
                                  <p>{template.body}</p>
                                  <small>Updated {formatDate(template.updatedAt)}</small>
                                </div>
                                <div className="admin-template-item-actions">
                                  <button className="admin-secondary-button" type="button" disabled={busy} onClick={() => { setEditingTemplateId(template.id); setTemplateName(template.name); setTemplateBody(template.body); }}>Edit</button>
                                  <button className="admin-secondary-button danger" type="button" disabled={busy} onClick={() => void deleteTemplate(template)}>Delete</button>
                                </div>
                              </article>
                            ))}
                          </div>}
                  </section>
                </div>
              </div>}
            </section>
          ) : (
            <section className="admin-subpage">
              <div className="admin-subpage-heading">
                <div><p className="admin-eyebrow">AUDIT TRAIL</p><h1>Company activity logs</h1><p>Administrative changes performed by you and your company Users.</p></div>
                <button className="admin-secondary-button" type="button" onClick={() => setView("dashboard")}>Back to dashboard</button>
              </div>
              <section className="admin-panel">
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
                    <tbody>
                      {filteredAuditLogs.map((log) => (
                        <tr key={log.id}>
                          <td>{formatDate(log.createdAt)}</td>
                          <td>{log.user?.email ?? "System"}</td>
                          <td>{statusLabel(log.action)}</td>
                          <td>{log.targetType}{log.targetId ? ` · ${log.targetId.slice(-8)}` : ""}</td>
                          <td>{log.metadata ? JSON.stringify(log.metadata) : "—"}</td>
                        </tr>
                      ))}
                      {!logsLoading && filteredAuditLogs.length === 0 && <tr><td colSpan={5} className="admin-empty-cell">{searchTerm ? "No activity matches your search." : "No activity has been recorded yet."}</td></tr>}
                      {logsLoading && <tr><td colSpan={5} className="admin-empty-cell">Loading activity logs…</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>
            </section>
          )}

          {error && <p className="admin-feedback error" role="alert">{error}</p>}
          {notice && <p className="admin-feedback" role="status">{notice}</p>}
          <footer className="admin-footer">Relay · Company workspace</footer>
        </main>
      </div>

      {selectedAccount && (
        <div className="admin-modal-backdrop" role="presentation" onClick={() => setSelectedAccount(null)}>
          <section className="admin-account-modal" role="dialog" aria-modal="true" aria-labelledby="account-detail-title" onClick={(event) => event.stopPropagation()}>
            <div className="admin-modal-heading">
              <div><p className="admin-eyebrow">ACCOUNT DETAILS</p><h2 id="account-detail-title">{selectedAccount.profileName || "WhatsApp account"}</h2></div>
              <button type="button" aria-label="Close account details" onClick={() => setSelectedAccount(null)}><X size={18} /></button>
            </div>
            <dl>
              <div><dt>Account ID</dt><dd>{selectedAccount.id}</dd></div>
              <div><dt>Assigned User</dt><dd>{selectedAccount.owner.displayName || selectedAccount.owner.email} · {selectedAccount.owner.email}</dd></div>
              <div><dt>Mobile number</dt><dd>{selectedAccount.phoneNumber || "—"}</dd></div>
              <div><dt>Account type</dt><dd>{statusLabel(selectedAccount.accountType)}</dd></div>
              <div><dt>Connection</dt><dd><span className={`admin-connection-pill ${selectedAccount.status === "CONNECTED" ? "connected" : "disconnected"}`}><i />{statusLabel(selectedAccount.status)}</span></dd></div>
              <div><dt>Registered</dt><dd>{formatDate(selectedAccount.createdAt)}</dd></div>
              <div><dt>Connected</dt><dd>{formatDate(selectedAccount.connectedAt)}</dd></div>
              <div><dt>Last disconnected</dt><dd>{formatDate(selectedAccount.disconnectedAt)}</dd></div>
            </dl>
            <button className="admin-primary-button admin-modal-close" type="button" onClick={() => setSelectedAccount(null)}>Close</button>
          </section>
        </div>
      )}
    </div>
  );
}
