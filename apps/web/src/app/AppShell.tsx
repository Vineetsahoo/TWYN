import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { LogOut, Moon, Search, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dot, Kbd } from "@/components/ui/chip";
import { toast } from "@/components/ui/toast";
import { CommandPalette, usePalette } from "@/app/CommandPalette";
import { ChangePasswordDialog } from "@/features/account/ChangePasswordDialog";
import { NAV_GROUPS, navFor } from "@/app/nav";
import { OPEN_STATUSES } from "@/components/status";
import { useLiveFeed } from "@/lib/hooks/useLiveFeed";
import { useDecisions, useIncidents, useTwinStatus } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import { useEvents } from "@/lib/stores/events";
import { useTheme } from "@/lib/stores/theme";
import type { UserRole } from "@/lib/types";
import { cn, f2, initials } from "@/lib/utils";

const ROLES: UserRole[] = ["admin", "approver", "viewer"];
const ROLE_LABEL: Record<UserRole, string> = { admin: "Admin", approver: "Approver", viewer: "Viewer" };

/** Two offset squares: production and its twin. */
export function TwynMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("size-6 shrink-0", className)}>
      <rect x="2.5" y="2.5" width="13" height="13" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
      <rect x="8.5" y="8.5" width="13" height="13" rx="3" fill="var(--twin)" fillOpacity="0.16" stroke="var(--twin)" strokeWidth="2" />
    </svg>
  );
}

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
  const trusted = twin ? twin.tfs >= twin.threshold : undefined;

  const viewAs = async (role: UserRole) => {
    if (role === user?.role) return;
    try {
      await switchRole(role);
      toast(`You're now viewing Twyn as ${ROLE_LABEL[role].toLowerCase()}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not switch role", "crit");
    }
  };

  const current = navFor(pathname);
  const detail = pathname.startsWith("/incidents/") ? pathname.split("/")[2] : undefined;

  return (
    <div className="grid min-h-full grid-cols-[248px_minmax(0,1fr)] max-[860px]:grid-cols-1 max-[860px]:grid-rows-[auto_1fr]">
      <aside className="sticky top-0 flex h-screen flex-col border-r border-line bg-surface px-3 py-4 max-[860px]:static max-[860px]:z-20 max-[860px]:h-auto max-[860px]:border-r-0 max-[860px]:border-b max-[860px]:px-3 max-[860px]:py-2.5">
        <Link to="/" className="flex items-center gap-2.5 px-2 pb-4 max-[860px]:pb-2.5" aria-label="Twyn overview">
          <TwynMark />
          <span className="text-[17px] font-semibold tracking-[-0.01em]">Twyn</span>
        </Link>

        <Link
          to="/twin"
          className="group mx-0.5 mb-4 block rounded-xl border border-line bg-bg px-3 py-2.5 text-[13px] transition-colors hover:border-twin/50 max-[860px]:hidden"
        >
          <div className="flex items-center gap-2">
            <Dot tone="ok" />
            <span className="font-medium">prod-eu-1</span>
            <span className="ml-auto text-fg-3">Production</span>
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="inline-block size-[7px] shrink-0 rounded-full bg-twin" />
            <span className="font-medium">twin-eu-1</span>
            <span className="ml-auto text-fg-3 group-hover:text-twin">Twin</span>
          </div>
        </Link>

        <nav className="flex flex-col gap-4 overflow-y-auto max-[860px]:flex-row max-[860px]:gap-0.5 max-[860px]:overflow-x-auto" aria-label="Main">
          {NAV_GROUPS.map((g) => (
            <div key={g.label} className="flex flex-col gap-0.5 max-[860px]:shrink-0 max-[860px]:flex-row">
              <div className="px-2.5 pb-1 text-[12px] font-medium text-fg-3 max-[860px]:hidden">{g.label}</div>
              {g.items.map(({ to, label, icon: Icon, adminOnly }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === "/" || to === "/twin"}
                  className={({ isActive }) =>
                    cn(
                      "relative flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-[7px] font-medium text-fg-2 transition-colors duration-150 hover:bg-raised hover:text-fg pointer-coarse:py-3",
                      isActive && "bg-raised text-fg before:absolute before:inset-y-2 before:-left-3 before:w-[3px] before:rounded-r before:bg-fg max-[860px]:before:hidden",
                    )
                  }
                >
                  <Icon className="size-4 shrink-0" strokeWidth={1.75} />
                  <span className="whitespace-nowrap">{label}</span>
                  {to === "/approvals" && pending > 0 && (
                    <span className="ml-auto rounded-full bg-warn/12 px-1.5 text-xs font-semibold text-warn" aria-label={`${pending} waiting`}>
                      {pending}
                    </span>
                  )}
                  {to === "/incidents" && !!openCount && (
                    <span className="ml-auto text-xs text-fg-3" aria-label={`${openCount} open`}>
                      {openCount}
                    </span>
                  )}
                  {adminOnly && !can.admin(user) && <span className="ml-auto text-xs text-fg-3">Admin</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="mt-auto flex flex-col gap-2.5 border-t border-line px-1 pt-3.5 max-[860px]:hidden">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-fg text-xs font-semibold text-bg">{initials(user?.displayName ?? "?")}</span>
            <div className="min-w-0">
              <div className="truncate font-medium">{user?.displayName}</div>
              <div className="text-[12.5px] text-fg-3">{user ? ROLE_LABEL[user.role] : ""}</div>
            </div>
            <span className="ml-auto" />
            {import.meta.env.VITE_DEMO !== "1" && <ChangePasswordDialog />}
            <Button
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label="Sign out"
              title="Sign out"
              onClick={() => {
                logout();
                navigate("/login");
              }}
            >
              <LogOut />
            </Button>
          </div>
          <div>
            <div className="mb-1.5 text-[12px] font-medium text-fg-3">Preview the app as</div>
            <div className="relative grid grid-cols-3 rounded-lg bg-raised p-0.5" role="group" aria-label="View as role">
              <span
                aria-hidden
                className="absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md bg-surface shadow-card ring-1 ring-line transition-transform duration-300 ease-[var(--ease-out-soft)]"
                style={{ transform: `translateX(${Math.max(0, ROLES.indexOf(user?.role ?? "admin")) * 100}%)` }}
              />
              {ROLES.map((r) => (
                <button
                  key={r}
                  onClick={() => viewAs(r)}
                  aria-pressed={user?.role === r}
                  className={cn("relative z-10 rounded-md px-1 py-1.5 text-xs font-medium text-fg-3 transition-colors pointer-coarse:py-3", user?.role === r && "text-fg")}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-bg/85 px-7 backdrop-blur-md max-[860px]:gap-2 max-[860px]:px-4">
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13.5px]">
            <span className="text-fg-3 max-[560px]:hidden">{NAV_GROUPS.find((g) => g.items.includes(current!))?.label ?? "Twyn"}</span>
            <span className="text-fg-3 max-[560px]:hidden">/</span>
            {detail ? (
              <>
                <Link to={current?.to ?? "/"} className="text-fg-3 hover:text-fg">
                  {current?.label}
                </Link>
                <span className="text-fg-3">/</span>
                <span className="truncate font-medium">{detail}</span>
              </>
            ) : (
              <span className="truncate font-medium">{current?.label ?? "Not found"}</span>
            )}
          </nav>
          <span className="flex-1" />
          <button
            onClick={openPalette}
            className="flex h-9 w-[min(300px,28vw)] items-center gap-2 rounded-lg border border-line-2 bg-surface px-3 text-[13.5px] text-fg-3 shadow-card transition-colors hover:border-fg-3/50 max-[860px]:w-auto"
            aria-label="Open command palette"
          >
            <Search className="size-4" />
            <span className="max-[860px]:hidden">Search or jump to…</span>
            <span className="ml-auto max-[860px]:hidden">
              <Kbd>Ctrl K</Kbd>
            </span>
          </button>
          <Link
            to="/twin/fidelity"
            title={trusted === false ? "Twin fidelity is below the threshold: fixes need a human" : "Twin fidelity score"}
            className={cn(
              "flex h-9 items-center gap-2 rounded-lg border px-2.5 text-[13px] whitespace-nowrap transition-colors max-[700px]:hidden",
              trusted === false ? "border-warn/40 bg-warn/8 text-warn" : "border-twin/30 bg-twin-soft text-twin hover:border-twin/60",
            )}
          >
            <span className="font-medium">Fidelity</span>
            <span className="font-semibold">{f2(twin?.tfs)}</span>
          </Link>
          <span
            className="flex h-9 items-center gap-1.5 px-1 text-[13px] text-fg-2"
            title={connected ? "Receiving live updates" : "Live updates paused. Reconnecting…"}
            role="status"
          >
            <Dot tone={connected ? "ok" : "warn"} pulse={connected} />
            <span className="max-[860px]:hidden">{connected ? "Live" : "Reconnecting"}</span>
          </span>
          <Button size="icon" variant="ghost" aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} title="Toggle theme" onClick={toggle}>
            {theme === "dark" ? <Sun /> : <Moon />}
          </Button>
        </header>
        <main key={pathname} className="w-full max-w-[1360px] animate-page-in px-7 pt-6 pb-12 max-[860px]:px-4 max-[860px]:pt-4">
          <Outlet />
        </main>
      </div>
      <CommandPalette />
    </div>
  );
}
