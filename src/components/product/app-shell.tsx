import { useState } from "react";
import { Link, NavLink, Outlet } from "react-router";
import {
  ArrowUpRight,
  BarChart3,
  Blocks,
  BookOpenCheck,
  ChevronDown,
  CircleDollarSign,
  CircleGauge,
  Clapperboard,
  Database,
  FileCheck2,
  FolderKanban,
  Globe2,
  Handshake,
  LayoutDashboard,
  Languages,
  LogOut,
  Menu,
  MessagesSquare,
  Network,
  Palette,
  Puzzle,
  ScanSearch,
  Settings2,
  Search,
  Send,
  Share2,
  Sparkles,
  UsersRound,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { NAV_GROUPS, PAGE_COPY } from "@/lib/plain-copy";
import { useWorkspace } from "./workspace-provider";
import { localeOptions, useLocale, type Locale } from "@/providers/locale";
import { LocalizedView } from "./localized-view";

const navigation = [
  { to: "/", label: "Executive ledger", icon: LayoutDashboard, end: true },
  { to: "/launchpad", label: "Market launchpad", icon: BookOpenCheck },
  { to: "/revenue", label: "Revenue assurance", icon: Handshake },
  { to: "/campaigns", label: "Campaigns", icon: FolderKanban },
  { to: "/owners", label: "Owner returns", icon: UsersRound },
  { to: "/geography", label: "Geography", icon: Globe2 },
  { to: "/creative", label: "Creative studio", icon: Palette },
  { to: "/seo", label: "SEO & AI content", icon: Search },
  { to: "/video", label: "Video production", icon: Clapperboard },
  { to: "/growth", label: "Engagers & outbound", icon: Send },
  { to: "/messaging", label: "Permissioned messaging", icon: MessagesSquare },
  { to: "/social", label: "Social publishing", icon: Share2 },
  { to: "/decisions", label: "Jev decision gateway", icon: CircleGauge },
  { to: "/approvals", label: "Approvals", icon: FileCheck2 },
  { to: "/data", label: "Data & sources", icon: Database },
  { to: "/dashboards", label: "Dashboards", icon: BarChart3 },
  { to: "/automations", label: "AI & automations", icon: Sparkles },
  { to: "/operations", label: "Operations & connectors", icon: Network },
  { to: "/intelligence", label: "Intelligence & enrichment", icon: ScanSearch },
  { to: "/platform", label: "Memory, plugins & runtime", icon: Puzzle },
  { to: "/acquisition", label: "Acquisition & CRM", icon: UsersRound },
  { to: "/settings", label: "Workspace settings", icon: Settings2 },
];

export function AppShell() {
  const { workspaces, workspaceId, selectWorkspace, workspace, readOnlyDemo, isAuthenticated, user, logout } = useWorkspace();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { locale, setLocale, t } = useLocale();
  return (
    <LocalizedView>
    <div className="app-frame">
      <aside className={cn("sidebar", mobileOpen && "sidebar-open")}>
        <div className="brand-row">
          <Link to="/" className="brand" aria-label="Marketing Engine home">
            <span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span>
            <span>MARKETING<br />ENGINE</span>
          </Link>
          <button className="icon-button mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close navigation"><X className="size-5" /></button>
        </div>
        <div className="workspace-select-wrap">
          <label htmlFor="workspace-select">Workspace</label>
          <div className="select-with-icon">
            <select id="workspace-select" value={workspaceId ?? ""} onChange={(event) => selectWorkspace(Number(event.target.value))} disabled={!workspaceId}>
              {workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <ChevronDown className="size-4" aria-hidden="true" />
          </div>
          <div className="workspace-meta"><span className="live-dot" />{readOnlyDemo ? t("Read-only public demo") : `${t(workspace?.role ?? "viewer")} ${t("access")}`}</div>
        </div>
        <div className="locale-control">
          <label htmlFor="interface-locale"><Languages className="size-4" aria-hidden="true" />{t("Interface language")}</label>
          <div className="select-with-icon">
            <select id="interface-locale" value={locale} onChange={event => setLocale(event.target.value as Locale)}>
              {localeOptions.map(option => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
            </select>
            <ChevronDown className="size-4" aria-hidden="true" />
          </div>
        </div>
        <nav className="primary-nav" aria-label="Product navigation">
          {/* Grouped, plain-language sidebar (src/lib/plain-copy.ts). */}
          {NAV_GROUPS.map((group) => (
            <div key={group} className="nav-group">
              <div className="nav-group-label">{t(group)}</div>
              {navigation
                .filter(({ to }) => (PAGE_COPY[to]?.group ?? "Setup") === group)
                .sort((a, b) => Object.keys(PAGE_COPY).indexOf(a.to) - Object.keys(PAGE_COPY).indexOf(b.to))
                .map(({ to, label, icon: Icon, end }) => (
                <NavLink key={to} to={to} end={end} onClick={() => setMobileOpen(false)} className={({ isActive }) => cn("nav-link", isActive && "nav-active")}>
                  <Icon className="size-[17px]" strokeWidth={1.7} aria-hidden="true" />
                  <span>{t(PAGE_COPY[to]?.label ?? label)}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="open-source-note"><Blocks className="size-4" /><span>Warehouse-first.<br />Approval-gated.</span></div>
          {isAuthenticated ? (
            <div className="account-row">
              <div className="account-copy"><strong>{user?.name ?? "Workspace user"}</strong><span>{user?.email ?? "Email not verified yet"}</span></div>
              <button className="icon-button" onClick={logout} title="Sign out" aria-label="Sign out"><LogOut className="size-4" /></button>
            </div>
          ) : (
            import.meta.env.VITE_AUTH_MODE === "keycloak"
              // Full page load so the gateway (APISIX openid-connect) can run the Keycloak sign-in.
              ? <a href="/login" className="sign-in-link">Sign in<ArrowUpRight className="size-4" /></a>
              : <Link to="/login" className="sign-in-link">Sign in<ArrowUpRight className="size-4" /></Link>
          )}
        </div>
      </aside>
      {mobileOpen ? <button className="sidebar-scrim" onClick={() => setMobileOpen(false)} aria-label="Close navigation overlay" /> : null}
      <div className="main-column">
        <header className="mobile-header">
          <button className="icon-button" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Menu className="size-5" /></button>
          <Link to="/" className="brand"><span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span><span>MARKETING ENGINE</span></Link>
          <CircleDollarSign className="size-5 text-[var(--cyan)]" aria-hidden="true" />
        </header>
        <main className="main-content" id="main-content"><Outlet /></main>
        <footer className="app-footer">
          <span>Marketing Engine · Open measurement infrastructure</span>
          <a href="https://github.com/munisp/marketingengine" target="_blank" rel="noreferrer">GitHub repository<ArrowUpRight className="size-3" /></a>
        </footer>
      </div>
    </div>
    </LocalizedView>
  );
}
