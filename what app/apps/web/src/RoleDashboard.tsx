import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Eye,
  EyeOff,
  FileText,
  Home,
  Layers,
  LayoutDashboard,
  LogOut,
  Bell,
  LockKeyhole,
  Mail,
  MessageCircle,
  Network,
  QrCode,
  Search,
  Settings,
  UsersRound,
  X
} from "lucide-react";
import "./role-dashboard.css";

type Role = "SUPER_ADMIN" | "ADMIN";
type DashboardUser = { id: string; email: string; role: Role; };
type DashboardStats = {
  admins?: number;
  users?: number;
  totalUsers?: number;
  totalAccounts?: number;
  activeAccounts?: number;
  nonActiveAccounts?: number;
  connectedAccounts?: number;
  disconnectedAccounts?: number;
  messagesSent?: number;
  messagesReceived?: number;
  scannerLimit?: number;
  scannerCapacity?: number;
  assignedScanners?: number;
  allocatedScanners?: number;
  availableScanners?: number;
};
type ManagedAccount = {
  id: string;
  email: string;
  isActive: boolean;
  scannerLimit: number;
  allocatedScanners?: number;
  assignedScanners?: number;
  createdAt: string;
};
type ScannerCapacityRequest = {
  id: string;
  requestedCapacity: number;
  createdAt: string;
  admin: { id: string; email: string; scannerLimit: number; scannerCapacity: number };
};
type Company = {
  id: string;
  email: string;
  isActive: boolean;
  scannerLimit: number;
  scannerCapacity: number;
  createdAt: string;
  totalUsers: number;
  allocatedScanners: number;
  totalAccounts: number;
  activeAccounts: number;
  nonActiveAccounts: number;
};
type QuickReplyTemplate = {
  id: string;
  name: string;
  body: string;
  createdAt: string;
  updatedAt: string;
};
type AccountStatus = "NOT_CONFIGURED" | "CONNECTING" | "CONNECTED" | "DISCONNECTED" | "SESSION_EXPIRED" | "ERROR";
type CompanyAccount = {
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
    admin: { id: string; email: string } | null;
  };
};
type AccountPage = { accounts: CompanyAccount[]; nextCursor: string | null };
type DashboardTab = "overview" | "companies" | "management" | "templates";

type Props = {
  user: DashboardUser;
  csrfToken: string;
  onLogout: () => void;
};

function numberField(formData: FormData, name: string): number {
  return Number(formData.get(name));
}

async function responseJson<T>(response: Response): Promise<T & { error?: { message?: string } }> {
  return await response.json() as T & { error?: { message?: string } };
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function readableStatus(status: string): string {
  return status.toLowerCase().replaceAll("_", " ");
}

const superAdminStatIcons = {
  accounts: MessageCircle,
  active: CheckCircle2,
  inactive: EyeOff,
  companies: Building2,
  users: UsersRound,
  scanners: Layers,
  allocated: Network,
  available: QrCode,
  messages: Mail
} as const;

export default function RoleDashboard({ user, csrfToken, onLogout }: Props) {
  const isSuperAdmin = user.role === "SUPER_ADMIN";
  const basePath = isSuperAdmin ? "/api/super-admin" : "/api/admin";
  const [activeTab, setActiveTab] = useState<DashboardTab>("overview");
  const [activeSuperSidebarItem, setActiveSuperSidebarItem] = useState("overview");
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [managedAccounts, setManagedAccounts] = useState<ManagedAccount[]>([]);
  const [scannerCapacityRequests, setScannerCapacityRequests] = useState<ScannerCapacityRequest[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [passwordResetCompany, setPasswordResetCompany] = useState<Company | null>(null);
  const [adminResetPassword, setAdminResetPassword] = useState("");
  const [adminResetPasswordConfirm, setAdminResetPasswordConfirm] = useState("");
  const [adminResetPasswordVisible, setAdminResetPasswordVisible] = useState(false);
  const [adminResetError, setAdminResetError] = useState<string | null>(null);
  const [companyAccounts, setCompanyAccounts] = useState<CompanyAccount[]>([]);
  const [companyRefreshKey, setCompanyRefreshKey] = useState(0);
  const [templates, setTemplates] = useState<QuickReplyTemplate[]>([]);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState("");
  const [templateBody, setTemplateBody] = useState("");
  const [systemScannerCapacityInput, setSystemScannerCapacityInput] = useState("0");
  const [accountCursor, setAccountCursor] = useState<string | null>(null);
  const [accountSearchInput, setAccountSearchInput] = useState("");
  const [accountSearch, setAccountSearch] = useState("");
  const [accountStatus, setAccountStatus] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");
  const [selectedCompanyId, setSelectedCompanyId] = useState("");
  const [companyViewLoading, setCompanyViewLoading] = useState(false);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [loadingMoreAccounts, setLoadingMoreAccounts] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDashboard = useCallback(async () => {
    setError(null);
    const listPath = isSuperAdmin ? "/admins" : "/users";
    const [statsResponse, listResponse] = await Promise.all([
      fetch(`${basePath}/dashboard`),
      fetch(`${basePath}${listPath}`)
    ]);
    const requestsResponse = isSuperAdmin ? await fetch(`${basePath}/scanner-capacity-requests`) : null;
    const statsResult = await responseJson<DashboardStats>(statsResponse);
    const listResult = await responseJson<{ admins?: ManagedAccount[]; users?: ManagedAccount[] }>(listResponse);
    const requestsResult = requestsResponse
      ? await responseJson<{ requests?: ScannerCapacityRequest[] }>(requestsResponse)
      : { requests: [] };
    if (!statsResponse.ok) throw new Error(statsResult.error?.message ?? "Could not load dashboard statistics.");
    if (!listResponse.ok) throw new Error(listResult.error?.message ?? "Could not load managed accounts.");
    if (requestsResponse && !requestsResponse.ok) throw new Error(requestsResult.error?.message ?? "Could not load scanner capacity requests.");
    setStats(statsResult);
    if (isSuperAdmin) setSystemScannerCapacityInput(String(statsResult.scannerCapacity ?? 0));
    setManagedAccounts(isSuperAdmin ? listResult.admins ?? [] : listResult.users ?? []);
    setScannerCapacityRequests(requestsResult.requests ?? []);
  }, [basePath, isSuperAdmin]);

  async function saveSystemScannerCapacity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/super-admin/scanner-capacity", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ scannerCapacity: Number(systemScannerCapacityInput) })
      });
      const result = await responseJson<{ scannerCapacity?: number; error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not save system scanner capacity.");
      setNotice(`System scanner capacity set to ${result.scannerCapacity ?? systemScannerCapacityInput}.`);
      await loadDashboard();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save system scanner capacity.");
    } finally {
      setBusy(false);
    }
  }

  async function reviewScannerCapacityRequest(capacityRequest: ScannerCapacityRequest, action: "APPROVE" | "REJECT") {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/super-admin/scanner-capacity-requests/${encodeURIComponent(capacityRequest.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ action })
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not review the scanner capacity request.");
      setNotice(action === "APPROVE"
        ? `Approved ${capacityRequest.admin.email} for ${capacityRequest.requestedCapacity} scanner slots.`
        : `Rejected the scanner capacity request from ${capacityRequest.admin.email}.`);
      setCompanyRefreshKey((current) => current + 1);
      await loadDashboard();
    } catch (reviewError) {
      setError(reviewError instanceof Error ? reviewError.message : "Could not review the scanner capacity request.");
    } finally {
      setBusy(false);
    }
  }

  async function resetCompanyAdminPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passwordResetCompany) return;
    if (adminResetPassword !== adminResetPasswordConfirm) {
      setAdminResetError("The new password and confirmation do not match.");
      return;
    }

    setBusy(true);
    setAdminResetError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/super-admin/admins/${encodeURIComponent(passwordResetCompany.id)}/reset-password`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ password: adminResetPassword })
      });
      if (!response.ok) {
        const result = await responseJson<{ error?: { message?: string } }>(response);
        throw new Error(result.error?.message ?? "Could not reset the Admin password.");
      }
      setNotice(`Password reset for ${passwordResetCompany.email}. They must sign in again.`);
      setPasswordResetCompany(null);
      setAdminResetPassword("");
      setAdminResetPasswordConfirm("");
      setAdminResetPasswordVisible(false);
    } catch (resetError) {
      setAdminResetError(resetError instanceof Error ? resetError.message : "Could not reset the Admin password.");
    } finally {
      setBusy(false);
    }
  }

  function closePasswordReset() {
    if (busy) return;
    setPasswordResetCompany(null);
    setAdminResetPassword("");
    setAdminResetPasswordConfirm("");
    setAdminResetPasswordVisible(false);
    setAdminResetError(null);
  }

  useEffect(() => {
    void loadDashboard().catch((loadError: unknown) => {
      setError(loadError instanceof Error ? loadError.message : "Could not load the dashboard.");
    });
  }, [loadDashboard]);

  const loadTemplates = useCallback(async () => {
    const response = await fetch(`${basePath}/templates`);
    const result = await responseJson<{ templates?: QuickReplyTemplate[] }>(response);
    if (!response.ok) throw new Error(result.error?.message ?? "Could not load quick reply templates.");
    setTemplates(result.templates ?? []);
  }, [basePath]);

  useEffect(() => {
    if (isSuperAdmin || activeTab !== "templates") return;
    let cancelled = false;
    setTemplatesLoading(true);
    setError(null);
    void loadTemplates()
      .catch((loadError: unknown) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Could not load templates.");
      })
      .finally(() => {
        if (!cancelled) setTemplatesLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeTab, isSuperAdmin, loadTemplates]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setAccountSearch(accountSearchInput.trim()), 250);
    return () => window.clearTimeout(timeout);
  }, [accountSearchInput]);

  const accountQuery = useCallback((cursor?: string | null) => {
    const query = new URLSearchParams({ limit: "50" });
    if (accountSearch) query.set("q", accountSearch);
    if (accountStatus !== "ALL") query.set("status", accountStatus);
    if (selectedCompanyId) query.set("adminId", selectedCompanyId);
    if (cursor) query.set("cursor", cursor);
    return query.toString();
  }, [accountSearch, accountStatus, selectedCompanyId]);

  useEffect(() => {
    if (!isSuperAdmin || activeTab !== "companies") return;
    let cancelled = false;
    setCompanyViewLoading(true);
    setError(null);
    setCompanyAccounts([]);
    setAccountCursor(null);

    async function loadCompaniesAndAccounts() {
      try {
        const [companiesResponse, accountsResponse] = await Promise.all([
          fetch(`${basePath}/companies`),
          fetch(`${basePath}/accounts?${accountQuery()}`)
        ]);
        const companiesResult = await responseJson<{ companies?: Company[] }>(companiesResponse);
        const accountsResult = await responseJson<AccountPage>(accountsResponse);
        if (!companiesResponse.ok) throw new Error(companiesResult.error?.message ?? "Could not load companies.");
        if (!accountsResponse.ok) throw new Error(accountsResult.error?.message ?? "Could not load WhatsApp account details.");
        if (cancelled) return;
        setCompanies(companiesResult.companies ?? []);
        setCompanyAccounts(accountsResult.accounts ?? []);
        setAccountCursor(accountsResult.nextCursor);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not load company account details.");
        }
      } finally {
        if (!cancelled) setCompanyViewLoading(false);
      }
    }

    void loadCompaniesAndAccounts();
    return () => { cancelled = true; };
  }, [accountQuery, activeTab, basePath, companyRefreshKey, isSuperAdmin]);

  async function loadMoreAccounts() {
    if (!accountCursor || loadingMoreAccounts) return;
    setLoadingMoreAccounts(true);
    setError(null);
    try {
      const response = await fetch(`${basePath}/accounts?${accountQuery(accountCursor)}`);
      const result = await responseJson<AccountPage>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not load more accounts.");
      setCompanyAccounts((current) => [...current, ...(result.accounts ?? [])]);
      setAccountCursor(result.nextCursor);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load more accounts.");
    } finally {
      setLoadingMoreAccounts(false);
    }
  }

  async function saveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const path = editingTemplateId ? `/templates/${editingTemplateId}` : "/templates";
      const response = await fetch(`${basePath}${path}`, {
        method: editingTemplateId ? "PATCH" : "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ name: templateName, body: templateBody })
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not save the quick reply.");
      setTemplateName("");
      setTemplateBody("");
      setEditingTemplateId(null);
      setNotice(editingTemplateId ? "Quick reply updated." : "Quick reply created for your company.");
      await loadTemplates();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save the quick reply.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteTemplate(template: QuickReplyTemplate) {
    if (!window.confirm(`Delete the "${template.name}" quick reply for this company?`)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`${basePath}/templates/${template.id}`, {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken }
      });
      if (!response.ok) {
        const result = await responseJson<{ error?: { message?: string } }>(response);
        throw new Error(result.error?.message ?? "Could not delete the quick reply.");
      }
      if (editingTemplateId === template.id) {
        setEditingTemplateId(null);
        setTemplateName("");
        setTemplateBody("");
      }
      setNotice("Quick reply deleted.");
      await loadTemplates();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete the quick reply.");
    } finally {
      setBusy(false);
    }
  }

  async function createManagedAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const form = event.currentTarget;
    const formData = new FormData(form);
    const requestedScannerLimit = isSuperAdmin ? numberField(formData, "scannerLimit") : 0;
    if (isSuperAdmin && requestedScannerLimit > availableAdminScanners) {
      setError(`Only ${availableAdminScanners} system scanner slots are currently available. Increase total system scanner capacity before creating an Admin with more slots.`);
      setBusy(false);
      return;
    }
    const path = isSuperAdmin ? "/admins" : "/users";
    try {
      const response = await fetch(`${basePath}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({
          email: formData.get("email"),
          password: formData.get("password"),
          ...(isSuperAdmin ? { scannerLimit: requestedScannerLimit } : {})
        })
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not create the account.");
      form.reset();
      setNotice(`${isSuperAdmin ? "Admin" : "User"} account created.`);
      if (isSuperAdmin) setCompanyRefreshKey((current) => current + 1);
      await loadDashboard();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Could not create the account.");
    } finally {
      setBusy(false);
    }
  }

  async function updateManagedAccount(account: ManagedAccount, scannerLimit: number) {
    const maxAllowed = account.scannerLimit + availableAdminScanners;
    if (isSuperAdmin && scannerLimit > maxAllowed) {
      setError(
        availableAdminScanners === 0
          ? "No system scanner slots are available to grant. Increase System scanner capacity above the current Admin allocations, then save this Admin limit again."
          : `Only ${availableAdminScanners} additional system scanner slots are available. Increase System scanner capacity before granting more.`
      );
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const path = isSuperAdmin ? `/admins/${account.id}` : `/users/${account.id}`;
    try {
      const response = await fetch(`${basePath}${path}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify(isSuperAdmin ? { scannerLimit, isActive: account.isActive } : { isActive: account.isActive })
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not update the scanner allocation.");
      setNotice("Scanner allocation updated.");
      if (isSuperAdmin) setCompanyRefreshKey((current) => current + 1);
      await loadDashboard();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Could not update the scanner allocation.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(account: ManagedAccount) {
    setBusy(true);
    setError(null);
    setNotice(null);
    const path = isSuperAdmin ? `/admins/${account.id}` : `/users/${account.id}`;
    try {
      const response = await fetch(`${basePath}${path}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ isActive: !account.isActive })
      });
      const result = await responseJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not change account status.");
      setNotice(`${isSuperAdmin ? "Admin" : "User"} ${account.isActive ? "deactivated" : "activated"}.`);
      if (isSuperAdmin) setCompanyRefreshKey((current) => current + 1);
      await loadDashboard();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Could not change account status.");
    } finally {
      setBusy(false);
    }
  }

  const cards = useMemo(() => isSuperAdmin
    ? [
        ["Total WhatsApp accounts", stats?.totalAccounts, "accounts"],
        ["Active accounts", stats?.activeAccounts ?? stats?.connectedAccounts, "active"],
        ["Non-active accounts", stats?.nonActiveAccounts ?? stats?.disconnectedAccounts, "inactive"],
        ["Companies", stats?.admins, "companies"],
        ["Users", stats?.users, "users"],
        ["System scanner capacity", stats?.scannerCapacity, "scanners"],
        ["Admin allocations", stats?.allocatedScanners, "allocated"],
        ["Available scanners", stats?.availableScanners, "available"],
        ["Messages received", stats?.messagesReceived, "messages"]
      ] as const
    : [
        ["Users", stats?.totalUsers, "users"],
        ["Assigned scanners", stats?.scannerLimit, "scanners"],
        ["Allocated scanners", stats?.assignedScanners, "allocated"],
        ["Available scanners", stats?.availableScanners, "available"],
        ["Connected accounts", stats?.connectedAccounts, "active"],
        ["Messages received", stats?.messagesReceived, "messages"]
      ] as const, [isSuperAdmin, stats]);

  const navigation = [
    { id: "overview" as const, label: "Dashboard", Icon: LayoutDashboard },
    { id: "management" as const, label: "Users", Icon: UsersRound },
    { id: "templates" as const, label: "Templates", Icon: FileText }
  ];

  const superAdminSidebarItems = [
    { id: "overview", label: "Overview", Icon: Home, tab: "overview" as const },
    { id: "companies", label: "Companies", Icon: Building2, tab: "companies" as const }
  ];

  const availableAdminScanners = stats?.availableScanners ?? 0;
  const searchTerm = accountSearch.trim().toLocaleLowerCase();
  const filteredCompanies = useMemo(
    () => companies.filter((company) => !searchTerm || company.email.toLocaleLowerCase().includes(searchTerm)),
    [companies, searchTerm]
  );
  const filteredCapacityRequests = useMemo(
    () => scannerCapacityRequests.filter((capacityRequest) =>
      !searchTerm || capacityRequest.admin.email.toLocaleLowerCase().includes(searchTerm)
    ),
    [scannerCapacityRequests, searchTerm]
  );
  const systemCapacity = stats?.scannerCapacity ?? 0;
  const allocatedSystemScanners = stats?.allocatedScanners ?? 0;
  const scannerUtilization = systemCapacity > 0
    ? Math.min(100, (allocatedSystemScanners / systemCapacity) * 100)
    : 0;

  function openStatDestination(kind: string) {
    const destination = ["accounts", "active", "inactive", "companies", "users", "allocated"].includes(kind)
      ? "companies"
      : "overview";
    setActiveTab(destination);
    setActiveSuperSidebarItem(destination);
  }

  function selectSuperAdminSidebarItem(item: (typeof superAdminSidebarItems)[number]) {
    setActiveSuperSidebarItem(item.id);
    setActiveTab(item.tab);
  }

  return (
    <div className={`role-workspace${isSuperAdmin ? " super-admin-workspace" : ""}`}>
      <aside className={`role-sidebar${isSuperAdmin ? " role-super-sidebar" : ""}`} aria-label="Main navigation">
        {isSuperAdmin ? (
          <>
            <div className="role-super-brand">
              <span className="role-super-brand-mark">R</span>
              <strong>Relay<br />Management</strong>
            </div>
            <nav className="role-super-sidebar-nav" aria-label="Super Admin sections">
              {superAdminSidebarItems.map((item) => {
                const { id, label, Icon } = item;
                return (
                  <button
                    className={`role-super-sidebar-link${activeSuperSidebarItem === id ? " selected" : ""}`}
                    key={id}
                    type="button"
                    aria-current={activeSuperSidebarItem === id ? "page" : undefined}
                    title={label}
                    onClick={() => selectSuperAdminSidebarItem(item)}
                  >
                    <Icon size={18} strokeWidth={2} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="role-super-profile">
              <span className="role-super-profile-mark">S</span>
              <span className="role-super-profile-copy"><strong>Super Admin</strong><small>{user.email}</small></span>
              <ChevronDown size={15} />
            </div>
          </>
        ) : (
          <>
            <div className="brand-mark role-brand-mark"><span>r</span></div>
            <div className="role-sidebar-divider" />
            <nav className="role-sidebar-nav">
              {navigation.map(({ id, label, Icon }) => (
                <button
                  className={`role-nav-button${activeTab === id ? " selected" : ""}`}
                  key={id}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-current={activeTab === id ? "page" : undefined}
                  onClick={() => setActiveTab(id)}
                >
                  <Icon size={19} strokeWidth={1.8} />
                </button>
              ))}
            </nav>
            <div className="role-sidebar-bottom">
              <button className="role-nav-button" type="button" aria-label="Help" title="Help"><CircleHelp size={18} /></button>
              <button className="role-nav-button" type="button" aria-label="Settings" title="Settings"><Settings size={18} /></button>
              <span className="role-user-avatar" title={user.email}>{user.email.slice(0, 1).toUpperCase()}</span>
            </div>
          </>
        )}
      </aside>

      <div className={`role-main${isSuperAdmin ? " role-main-super-admin" : ""}`}>
        <header className="role-topbar">
          <div className="role-workspace-label">
            <p className="eyebrow">WORKSPACE</p>
            <button type="button" className="role-workspace-switcher">My workspace <ChevronDown size={14} /></button>
          </div>
          <label className="role-global-search">
            <Search size={16} aria-hidden="true" />
            <span className="role-visually-hidden">Search workspace</span>
            <input
              type="search"
              value={accountSearchInput}
              onChange={(event) => {
                const value = event.target.value;
                setAccountSearchInput(value);
                if (isSuperAdmin && value.trim() && activeTab !== "companies") {
                  setActiveTab("companies");
                  setActiveSuperSidebarItem("companies");
                }
              }}
              placeholder="Search anything..."
            />
          </label>
          <div className="role-topbar-actions">
            <span className="role-private-label"><span />Private workspace</span>
            <button className="role-topbar-icon" type="button" aria-label="Notifications"><Bell size={18} /><i /></button>
            <span className="role-topbar-email">{user.email}</span>
            <button className="role-signout" type="button" onClick={onLogout}><LogOut size={15} />Sign out</button>
          </div>
        </header>

        <main className="role-content">
          {isSuperAdmin && activeTab === "overview" ? (
            <section className="role-super-hero">
              <div>
                <span className="role-super-eyebrow">RELAY MANAGEMENT</span>
                <h1>Super Admin Dashboard</h1>
                <p>Signed in as {user.email}</p>
              </div>
              <span className="role-super-scope"><CalendarDays size={16} />All-time system overview</span>
            </section>
          ) : !(isSuperAdmin && activeTab === "companies") && (
            <div className="role-page-heading">
              <div>
                <p className="eyebrow green">RELAY MANAGEMENT</p>
                <h1>{activeTab === "companies" ? "Companies" : activeTab === "management" ? (isSuperAdmin ? "Admin accounts" : "User accounts") : activeTab === "templates" ? "Quick reply templates" : (isSuperAdmin ? "Super Admin dashboard" : "Admin dashboard")}</h1>
                <p>{activeTab === "companies"
                  ? "Review each company tenant and its registered WhatsApp accounts."
                  : activeTab === "templates"
                    ? "Create shared message snippets for everyone in your company."
                    : `Signed in as ${user.email}`}</p>
              </div>
              {activeTab === "management" && (
                <span className="role-page-badge">{isSuperAdmin ? "SUPER ADMIN" : "ADMIN"}</span>
              )}
            </div>
          )}

          {activeTab !== "companies" && (
            <section className={`role-stat-grid${isSuperAdmin && activeTab === "overview" ? " role-super-stat-grid" : ""}`} aria-label="Dashboard statistics">
              {cards.map(([label, value, kind]) => (
                isSuperAdmin && activeTab === "overview"
                  ? (() => {
                      const Icon = superAdminStatIcons[kind as keyof typeof superAdminStatIcons];
                      return (
                        <button
                          className={`role-super-stat-card ${kind}`}
                          key={label}
                          type="button"
                          onClick={() => openStatDestination(kind)}
                          aria-label={`${label}: ${value ?? 0}. Open related details.`}
                        >
                          <span className="role-super-stat-icon"><Icon size={20} /></span>
                          <span className="role-super-stat-copy"><span>{label}</span><strong>{value === undefined ? "—" : value.toLocaleString()}</strong></span>
                          <span className="role-super-stat-arrow"><ArrowRight size={15} /></span>
                        </button>
                      );
                    })()
                  : <article className={`role-stat-card ${kind}`} key={label}>
                      <span>{label}</span>
                      <strong>{value ?? "—"}</strong>
                    </article>
              ))}
            </section>
          )}

          {activeTab === "overview" && (
            <div className={isSuperAdmin ? "role-super-dashboard-grid" : undefined}>
            <section className="role-overview-panel">
              <div className="role-panel-heading">
                <div>
                  <h2>{isSuperAdmin ? "Account health" : "Scanner capacity"}</h2>
                  <p>{isSuperAdmin ? "Live status summary for WhatsApp accounts across all companies." : "Review scanner allocation and account activity for your workspace."}</p>
                </div>
                <button className="role-subtle-button" type="button" onClick={() => void loadDashboard()}>Refresh</button>
              </div>
              {isSuperAdmin ? (
                <>
                  <div className="role-health-summary">
                    <div className="role-health-item">
                      <span className="role-health-icon active"><span /></span>
                      <div><strong>{stats?.activeAccounts ?? stats?.connectedAccounts ?? "—"}</strong><span>Connected and active</span></div>
                    </div>
                    <div className="role-health-item">
                      <span className="role-health-icon inactive"><span /></span>
                      <div><strong>{stats?.nonActiveAccounts ?? stats?.disconnectedAccounts ?? "—"}</strong><span>Disconnected or not active</span></div>
                    </div>
                    <div className="role-health-total">
                      <strong>{stats?.totalAccounts ?? "—"}</strong>
                      <span>Total WhatsApp accounts</span>
                    </div>
                  </div>
                  <form className="role-system-capacity-form" onSubmit={(event) => void saveSystemScannerCapacity(event)}>
                    <span className="role-capacity-icon"><Layers size={21} /></span>
                    <div>
                      <label htmlFor="system-scanner-capacity">Total system scanner capacity</label>
                      <p>Capacity cannot be lower than the scanner limits already assigned to Admins.</p>
                    </div>
                    <input
                      id="system-scanner-capacity"
                      type="number"
                      min={stats?.allocatedScanners ?? 0}
                      max={1_000_000}
                      step={1}
                      value={systemScannerCapacityInput}
                      onChange={(event) => setSystemScannerCapacityInput(event.target.value)}
                      disabled={busy}
                    />
                    <button className="role-subtle-button role-capacity-save" type="submit" disabled={busy}>{busy ? "Saving…" : "Save capacity"}</button>
                  </form>
                </>
              ) : (
                <div className="role-health-summary">
                  <div className="role-health-item">
                    <span className="role-health-icon active"><span /></span>
                    <div><strong>{stats?.assignedScanners ?? "—"}</strong><span>Scanners allocated to your users</span></div>
                  </div>
                  <div className="role-health-item">
                    <span className="role-health-icon inactive"><span /></span>
                    <div><strong>{stats?.availableScanners ?? "—"}</strong><span>Scanners still available</span></div>
                  </div>
                  <div className="role-health-total">
                    <strong>{stats?.scannerLimit ?? "—"}</strong>
                    <span>Total assigned capacity</span>
                  </div>
                </div>
              )}
            </section>
            {isSuperAdmin && (
              <section className="role-overview-panel role-utilization-panel">
                <div className="role-panel-heading">
                  <div><h2><Layers size={18} />Scanner utilization</h2></div>
                </div>
                <div className="role-utilization-content">
                  <div
                    className="role-utilization-donut"
                    style={{ background: `conic-gradient(#1764d8 ${scannerUtilization * 3.6}deg, #dce5f6 ${scannerUtilization * 3.6}deg 360deg)` }}
                    role="img"
                    aria-label={`${scannerUtilization.toFixed(1)} percent of system scanner capacity allocated`}
                  >
                    <div><strong>{scannerUtilization.toFixed(1)}%</strong><span>Utilized</span></div>
                  </div>
                  <div className="role-utilization-legend">
                    <div><span className="role-legend-dot allocated" /><span>Allocated</span><strong>{allocatedSystemScanners.toLocaleString()}</strong></div>
                    <div><span className="role-legend-dot available" /><span>Available</span><strong>{(stats?.availableScanners ?? 0).toLocaleString()}</strong></div>
                    <div className="role-utilization-total"><span>Total capacity</span><strong>{systemCapacity.toLocaleString()}</strong></div>
                  </div>
                </div>
              </section>
            )}
            </div>
          )}

          {activeTab === "companies" && isSuperAdmin && (
            <>
              <details className="role-management-card role-create-admin">
                <summary>Create Admin</summary>
                <form onSubmit={(event) => void createManagedAccount(event)}>
                  <label>Email address<input id="company-admin-email" name="email" type="email" autoComplete="email" required maxLength={254} /></label>
                  <label>Temporary password<input id="company-admin-password" name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
                  <label>Scanner capacity<input id="company-admin-scanners" name="scannerLimit" type="number" min={0} step={1} defaultValue={0} required /></label>
                  <p className="role-field-hint">{availableAdminScanners.toLocaleString()} scanner slots remain in the system capacity.</p>
                  <button className="primary-button role-primary-button" type="submit" disabled={busy}>{busy ? "Please wait…" : "Create Admin"}</button>
                </form>
              </details>

              <section className="role-management-card role-company-card">
                <div className="role-panel-heading">
                  <div>
                    <h2>Companies</h2>
                    <p>Each Admin workspace is treated as a company tenant.</p>
                  </div>
                  <span className="role-count-badge">{filteredCompanies.length} companies</span>
                </div>
                {companyViewLoading && companies.length === 0
                  ? <p className="role-empty-state">Loading company data…</p>
                  : filteredCompanies.length === 0
                    ? <p className="role-empty-state">{searchTerm ? "No companies match your search." : "No company workspaces yet. Create an Admin account to add one."}</p>
                    : <div className="role-table-wrap">
                        <table className="role-table">
                          <thead>
                            <tr>
                              <th>Company / Admin</th>
                              <th>Users</th>
                              <th>Assigned / pool / max</th>
                              <th>Total accounts</th>
                              <th>Active</th>
                              <th>Non-active</th>
                              <th>Company status</th>
                              <th>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredCompanies.map((company) => (
                              <tr key={company.id}>
                                <td><strong className="role-company-email">{company.email}</strong><small>Created {formatDate(company.createdAt)}</small></td>
                                <td>{company.totalUsers}</td>
                                <td>
                                  {company.allocatedScanners} / {company.scannerCapacity} / {company.scannerLimit}
                                  <form
                                    className="role-limit-form role-company-limit-form"
                                    onSubmit={(event) => {
                                      event.preventDefault();
                                      void updateManagedAccount(company, numberField(new FormData(event.currentTarget), "scannerLimit"));
                                    }}
                                  >
                                    <input
                                      name="scannerLimit"
                                      aria-label={`Maximum scanner grant for ${company.email}`}
                                      type="number"
                                      min={company.allocatedScanners}
                                      step={1}
                                      defaultValue={company.scannerLimit}
                                    />
                                    <button className="role-subtle-button" type="submit" disabled={busy}>Save</button>
                                  </form>
                                </td>
                                <td><strong>{company.totalAccounts}</strong></td>
                                <td><span className="role-inline-status connected">{company.activeAccounts}</span></td>
                                <td><span className="role-inline-status disconnected">{company.nonActiveAccounts}</span></td>
                                <td><span className={`role-status-pill ${company.isActive ? "connected" : "disconnected"}`}>{company.isActive ? "Active" : "Inactive"}</span></td>
                                <td>
                                  <div className="role-company-actions">
                                    <button className="role-subtle-button" type="button" disabled={busy} onClick={() => void toggleActive(company)}>
                                      {company.isActive ? "Deactivate" : "Activate"}
                                    </button>
                                    <button
                                      className="role-subtle-button"
                                      type="button"
                                      disabled={busy}
                                      onClick={() => {
                                        setPasswordResetCompany(company);
                                        setError(null);
                                        setNotice(null);
                                        setAdminResetError(null);
                                      }}
                                    >
                                      Reset password
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>}
              </section>

              <section className="role-management-card role-capacity-requests">
                <div className="role-panel-heading">
                  <div>
                    <h2>Scanner capacity requests</h2>
                    <p>Approve requests only when enough system capacity is available. Raising system capacity does not automatically approve a request.</p>
                  </div>
                  <span className="role-count-badge">{filteredCapacityRequests.length} pending</span>
                </div>
                {filteredCapacityRequests.length === 0
                  ? <p className="role-empty-state">{searchTerm ? "No capacity requests match your search." : "No pending scanner capacity requests."}</p>
                  : <div className="role-table-wrap">
                      <table className="role-table">
                        <thead>
                          <tr><th>Admin</th><th>Current grant / pool</th><th>Requested</th><th>Submitted</th><th>Actions</th></tr>
                        </thead>
                        <tbody>
                          {filteredCapacityRequests.map((capacityRequest) => (
                            <tr key={capacityRequest.id}>
                              <td><strong>{capacityRequest.admin.email}</strong></td>
                              <td>{capacityRequest.admin.scannerLimit} / {capacityRequest.admin.scannerCapacity}</td>
                              <td><strong>{capacityRequest.requestedCapacity}</strong></td>
                              <td>{formatDate(capacityRequest.createdAt)}</td>
                              <td>
                                <div className="role-request-actions">
                                  <button className="role-subtle-button" type="button" disabled={busy} onClick={() => void reviewScannerCapacityRequest(capacityRequest, "APPROVE")}>Approve</button>
                                  <button className="role-subtle-button danger" type="button" disabled={busy} onClick={() => void reviewScannerCapacityRequest(capacityRequest, "REJECT")}>Reject</button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>}
              </section>

              <section className="role-management-card role-company-card">
                <div className="role-panel-heading role-account-heading">
                  <div>
                    <h2>WhatsApp account details</h2>
                    <p>System-wide account registrations, ownership, connection status, and dates.</p>
                  </div>
                  <span className="role-count-badge">{companyAccounts.length}{accountCursor ? "+" : ""} accounts shown</span>
                </div>
                <div className="role-account-filters">
                  <label className="role-search-field">
                    <span className="role-visually-hidden">Search accounts</span>
                    <input type="search" value={accountSearchInput} onChange={(event) => setAccountSearchInput(event.target.value)} placeholder="Search company, user, phone, or account" />
                  </label>
                  <label>
                    <span className="role-visually-hidden">Filter by company</span>
                    <select value={selectedCompanyId} onChange={(event) => setSelectedCompanyId(event.target.value)}>
                      <option value="">All companies</option>
                      {companies.map((company) => <option key={company.id} value={company.id}>{company.email}</option>)}
                    </select>
                  </label>
                  <label>
                    <span className="role-visually-hidden">Filter by account status</span>
                    <select value={accountStatus} onChange={(event) => setAccountStatus(event.target.value as "ALL" | "ACTIVE" | "INACTIVE")}>
                      <option value="ALL">All statuses</option>
                      <option value="ACTIVE">Active</option>
                      <option value="INACTIVE">Non-active</option>
                    </select>
                  </label>
                </div>
                {companyViewLoading
                  ? <p className="role-empty-state">Loading account details…</p>
                  : companyAccounts.length === 0
                    ? <p className="role-empty-state">No WhatsApp accounts match these filters.</p>
                    : <div className="role-table-wrap">
                        <table className="role-table role-account-table">
                          <thead>
                            <tr>
                              <th>WhatsApp account</th>
                              <th>Company</th>
                              <th>Assigned user</th>
                              <th>Phone number</th>
                              <th>Type</th>
                              <th>Status</th>
                              <th>Registered</th>
                              <th>Connected</th>
                            </tr>
                          </thead>
                          <tbody>
                            {companyAccounts.map((account) => (
                              <tr key={account.id}>
                                <td>{account.profileName || "Unnamed account"}</td>
                                <td>{account.owner.admin?.email ?? "Unassigned"}</td>
                                <td>{account.owner.email}</td>
                                <td>{account.phoneNumber || "—"}</td>
                                <td>{readableStatus(account.accountType)}</td>
                                <td><span className={`role-status-pill ${account.status === "CONNECTED" ? "connected" : "disconnected"}`}>{readableStatus(account.status)}</span></td>
                                <td>{formatDate(account.createdAt)}</td>
                                <td>{formatDate(account.connectedAt)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>}
                {accountCursor && (
                  <button className="role-subtle-button role-load-more" type="button" disabled={loadingMoreAccounts || companyViewLoading} onClick={() => void loadMoreAccounts()}>
                    {loadingMoreAccounts ? "Loading…" : "Load more accounts"}
                  </button>
                )}
              </section>
            </>
          )}

          {activeTab === "templates" && !isSuperAdmin && (
            <section className="role-management-grid role-template-grid">
              <form className="role-management-card" onSubmit={(event) => void saveTemplate(event)}>
                <h2>{editingTemplateId ? "Edit quick reply" : "Create quick reply"}</h2>
                <label htmlFor="template-name">Template name</label>
                <input
                  id="template-name"
                  value={templateName}
                  onChange={(event) => setTemplateName(event.target.value)}
                  required
                  maxLength={80}
                  placeholder="Welcome message"
                />
                <label htmlFor="template-body">Message</label>
                <textarea
                  id="template-body"
                  className="role-template-body-input"
                  value={templateBody}
                  onChange={(event) => setTemplateBody(event.target.value)}
                  required
                  maxLength={4096}
                  rows={7}
                  placeholder="Write a reusable reply…"
                />
                <p className="role-field-hint">Shared with Users in your company. Select it in a chat to insert it, then review and send.</p>
                <div className="role-template-form-actions">
                  <button className="primary-button role-primary-button" type="submit" disabled={busy}>
                    {busy ? "Please wait…" : editingTemplateId ? "Save changes" : "Create template"}
                  </button>
                  {editingTemplateId && (
                    <button className="role-subtle-button" type="button" disabled={busy} onClick={() => {
                      setEditingTemplateId(null);
                      setTemplateName("");
                      setTemplateBody("");
                    }}>Cancel</button>
                  )}
                </div>
              </form>

              <section className="role-management-card">
                <div className="role-panel-heading">
                  <div>
                    <h2>Company templates</h2>
                    <p>These quick replies are available to Users in your company chat.</p>
                  </div>
                  <span className="role-count-badge">{templates.length} templates</span>
                </div>
                {templatesLoading
                  ? <p className="role-empty-state">Loading templates…</p>
                  : templates.length === 0
                    ? <p className="role-empty-state">No templates yet. Create one to make it available in chat.</p>
                    : <div className="role-table-wrap">
                        <table className="role-table role-template-table">
                          <thead><tr><th>Name</th><th>Message preview</th><th>Updated</th><th>Actions</th></tr></thead>
                          <tbody>
                            {templates.map((template) => (
                              <tr key={template.id}>
                                <td>{template.name}</td>
                                <td className="role-template-preview">{template.body}</td>
                                <td>{formatDate(template.updatedAt)}</td>
                                <td>
                                  <div className="role-template-actions">
                                    <button className="role-subtle-button" type="button" disabled={busy} onClick={() => {
                                      setEditingTemplateId(template.id);
                                      setTemplateName(template.name);
                                      setTemplateBody(template.body);
                                    }}>Edit</button>
                                    <button className="role-subtle-button danger" type="button" disabled={busy} onClick={() => void deleteTemplate(template)}>Delete</button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>}
              </section>
            </section>
          )}

          {activeTab === "management" && !isSuperAdmin && (
            <section className="role-management-grid">
              <form className="role-management-card" onSubmit={(event) => void createManagedAccount(event)}>
                <h2>Create User</h2>
                <label htmlFor="managed-display-name">Display name</label>
                <input id="managed-display-name" name="displayName" type="text" required maxLength={100} />
                <label htmlFor="managed-email">Email address</label>
                <input id="managed-email" name="email" type="email" autoComplete="email" required maxLength={254} />
                <label htmlFor="managed-password">Temporary password</label>
                <input id="managed-password" name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} />
                <p className="role-field-hint">Users receive scanner slots automatically in FIFO order.</p>
                <button className="primary-button role-primary-button" type="submit" disabled={busy}>{busy ? "Please wait…" : "Create User"}</button>
              </form>

              <section className="role-management-card">
                <div className="role-panel-heading">
                  <div>
                    <h2>Users in your company</h2>
                    <p>Manage account status and review scanner allocations.</p>
                  </div>
                  <span className="role-count-badge">{managedAccounts.length} accounts</span>
                </div>
                {managedAccounts.length === 0
                  ? <p className="role-empty-state">No managed accounts yet.</p>
                  : <div className="role-table-wrap">
                      <table className="role-table">
                        <thead><tr><th>Email</th><th>Scanners</th><th>Status</th><th>Actions</th></tr></thead>
                        <tbody>
                          {managedAccounts.map((account) => (
                            <tr key={account.id}>
                              <td>{account.email}<small>Created {formatDate(account.createdAt)}</small></td>
                              <td><strong>{account.scannerLimit}</strong><small>{account.assignedScanners ?? 0} WhatsApp accounts registered</small></td>
                              <td><span className={`role-status-pill ${account.isActive ? "connected" : "disconnected"}`}>{account.isActive ? "Active" : "Inactive"}</span></td>
                              <td><button className="role-subtle-button" type="button" disabled={busy} onClick={() => void toggleActive(account)}>{account.isActive ? "Deactivate" : "Activate"}</button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>}
              </section>
            </section>
          )}

          {passwordResetCompany && (
            <div className="role-password-reset-overlay">
              <form
                className="role-password-reset-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="admin-password-reset-title"
                onSubmit={(event) => void resetCompanyAdminPassword(event)}
              >
                <header>
                  <div>
                    <span className="role-password-reset-icon"><LockKeyhole size={17} /></span>
                    <div>
                      <h2 id="admin-password-reset-title">Reset Admin password</h2>
                      <p>{passwordResetCompany.email}</p>
                    </div>
                  </div>
                  <button className="role-password-reset-close" type="button" aria-label="Close dialog" disabled={busy} onClick={closePasswordReset}>
                    <X size={17} />
                  </button>
                </header>
                <label htmlFor="admin-reset-password">New password</label>
                <div className="role-password-reset-input">
                  <input
                    id="admin-reset-password"
                    type={adminResetPasswordVisible ? "text" : "password"}
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={128}
                    required
                    value={adminResetPassword}
                    onChange={(event) => setAdminResetPassword(event.target.value)}
                    placeholder="At least 12 characters"
                  />
                  <button
                    type="button"
                    aria-label={adminResetPasswordVisible ? "Hide new password" : "Show new password"}
                    aria-pressed={adminResetPasswordVisible}
                    onClick={() => setAdminResetPasswordVisible((visible) => !visible)}
                  >
                    {adminResetPasswordVisible ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
                <label htmlFor="admin-reset-password-confirm">Confirm new password</label>
                <input
                  className="role-password-reset-confirm"
                  id="admin-reset-password-confirm"
                  type={adminResetPasswordVisible ? "text" : "password"}
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                  value={adminResetPasswordConfirm}
                  onChange={(event) => setAdminResetPasswordConfirm(event.target.value)}
                  placeholder="Re-enter the new password"
                />
                <p className="role-password-reset-note">The Admin’s current password cannot be viewed. Resetting it signs them out of active sessions.</p>
                {adminResetError && <p className="role-password-reset-error" role="alert">{adminResetError}</p>}
                <footer>
                  <button className="role-subtle-button" type="button" disabled={busy} onClick={closePasswordReset}>Cancel</button>
                  <button className="primary-button role-primary-button" type="submit" disabled={busy}>
                    {busy ? "Resetting…" : "Reset password"}
                  </button>
                </footer>
              </form>
            </div>
          )}

          {error && <p className="role-notice error" role="alert">{error}</p>}
          {notice && <p className="role-notice" role="status">{notice}</p>}
          <footer className="role-page-footer">Relay workspace · {isSuperAdmin ? "System administration" : "Company administration"}</footer>
        </main>
      </div>
    </div>
  );
}
