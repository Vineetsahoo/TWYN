import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { LogOut, Moon, Search, Server, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dot, Kbd } from "@/components/ui/chip";
import { toast } from "@/components/ui/toast";
import { CommandPalette, usePalette } from "@/app/CommandPalette";
import { NAV } from "@/app/nav";
import { OPEN_STATUSES } from "@/components/status";
import { useLiveFeed } from "@/lib/hooks/useLiveFeed";
import { useDecisions, useIncidents, useTwinStatus } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import { useEvents } from "@/lib/stores/events";
import { useTheme } from "@/lib/stores/theme";
import type { UserRole } from "@/lib/types";
import { cn, f3, initials } from "@/lib/utils";

const ROLES: UserRole[] = ["admin", "approver", "viewer"];

export function AppShell() {
  const { user, switchRole, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const connected = useEvents((s) => s.connected);
  const openPalette = usePalette((s) => s.open);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useLiveFeed(true);

  const { data: incidents } = useIncidents();
  const { data: escalated } = useDecisions("escalated");
  const { data: twin } = useTwinStatus();
  const openCount = incidents?.items.filter((i) => OPEN_STATUSES.includes(i.status)).length;
  const pending = escalated?.items.length ?? 0;

  const viewAs = async (role: UserRole) => {
    if (role === user?.role) return;
    try {
      await switchRole(role);
      toast(`Viewing as ${role}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not switch role", "crit");
    }
  };

  const crumb =
    pathname === "/" ? "overview" : pathname.slice(1).replace(/\//g, " / ");

  return (
    <div className="grid min-h-full grid-cols-[232px_minmax(0,1fr)] max-[820px]:grid-cols-1 max-[820px]:grid-rows-[auto_1fr]">
      <aside className="sticky top-0 flex h-screen flex-col border-r border-line px-2.5 py-3.5 max-[820px]:static max-[820px]:h-auto max-[820px]:border-r-0 max-[820px]:border-b max-[820px]:px-3 max-[820px]:py-2.5">
        <Link to="/" className="flex items-center gap-2.5 px-2 pt-1 pb-3.5 text-[15px] font-semibold tracking-wide max-[820px]:pb-2.5">
          <span className="relative size-[18px] shrink-0 rounded border-2 border-fg after:absolute after:inset-[3px] after:rounded-[1px] after:bg-fg" />
          TWYN
        </Link>
        <div className="mx-1 mb-3.5 flex items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-2 text-[13px] max-[820px]:hidden">
          <Server className="size-4" />
          <span className="font-mono">prod-eu-1</span>
          <span className="ml-auto">
            <Dot tone="ok" />
          </span>
        </div>
        <nav className="flex flex-col gap-0.5 max-[820px]:flex-row max-[820px]:overflow-x-auto" aria-label="Main">
          {NAV.map(({ to, label, icon: Icon, adminOnly }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                cn(
                  "flex shrink-0 items-center gap-2.5 rounded-md px-2.5 py-2 font-medium text-fg-2 hover:bg-raised hover:text-fg pointer-coarse:py-3",
                  isActive && "bg-raised text-fg shadow-[inset_2px_0_0_var(--fg)]",
                )
              }
            >
              <Icon className="size-4 shrink-0" />
              <span className="whitespace-nowrap">{label}</span>
              {to === "/approvals" && pending > 0 && <span className="ml-auto font-mono text-xs text-warn">{pending}</span>}
              {to === "/incidents" && openCount != null && <span className="ml-auto font-mono text-xs text-fg-3">{openCount}</span>}
              {adminOnly && !can.admin(user) && <span className="ml-auto font-mono text-xs text-fg-3">admin</span>}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-2 border-t border-line px-1.5 pt-3 max-[820px]:hidden">
          <div className="flex items-center gap-2.5">
            <span className="grid size-[30px] shrink-0 place-items-center rounded-full border border-line-2 bg-raised text-xs font-semibold">
              {initials(user?.displayName ?? "?")}
            </span>
            <div className="min-w-0">
              <div className="truncate font-medium">{user?.displayName}</div>
              <div className="text-[13px] text-fg-3">{user?.role}</div>
            </div>
            <Button size="icon" className="ml-auto size-[30px]" aria-label="Sign out" title="Sign out" onClick={() => { logout(); navigate("/login"); }}>
              <LogOut />
            </Button>
          </div>
          <div className="text-[13px] font-medium text-fg-3">View as</div>
          <div className="grid grid-cols-3 overflow-hidden rounded-md border border-line" role="group" aria-label="View as role">
            {ROLES.map((r) => (
              <button
                key={r}
                onClick={() => viewAs(r)}
                aria-pressed={user?.role === r}
                className={cn(
                  "px-1 py-1.5 text-xs text-fg-2 [&+&]:border-l [&+&]:border-line pointer-coarse:py-3",
                  user?.role === r && "bg-accent text-accent-fg",
                )}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-[54px] items-center gap-3.5 border-b border-line bg-bg px-6 max-[820px]:gap-2.5 max-[820px]:px-4">
          <span className="truncate font-mono text-[13px] text-fg-3">
            prod-eu-1 / <b className="font-medium text-fg">{crumb}</b>
          </span>
          <span className="flex-1" />
          <button
            onClick={openPalette}
            className="flex h-[34px] w-[min(300px,30vw)] items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-fg-3 max-[820px]:w-auto"
            aria-label="Open command palette"
          >
            <Search className="size-4" />
            <span className="max-[820px]:hidden">Search or jump to…</span>
            <span className="ml-auto">
              <Kbd>Ctrl K</Kbd>
            </span>
          </button>
          <span className="rounded-md border border-line px-2 py-1 font-mono text-[13px] whitespace-nowrap max-[820px]:hidden">TFS {f3(twin?.tfs)}</span>
          <span className="flex items-center gap-1.5 text-[13px] text-fg-2" title={connected ? "Live feed connected" : "Live feed disconnected"}>
            <Dot tone={connected ? "ok" : "crit"} pulse={connected} />
            <span className="max-[820px]:hidden">{connected ? "Live" : "Offline"}</span>
          </span>
          <Button size="icon" aria-label="Toggle theme" title="Toggle theme" onClick={toggle}>
            {theme === "dark" ? <Sun /> : <Moon />}
          </Button>
        </header>
        <main className="w-full max-w-[1320px] p-6 max-[820px]:p-4">
          <Outlet />
        </main>
      </div>
      <CommandPalette />
    </div>
  );
}
