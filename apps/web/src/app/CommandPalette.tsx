import { useEffect } from "react";
import { Command } from "cmdk";
import { create } from "zustand";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { STATUS } from "@/components/status";
import { NAV } from "@/app/nav";
import { DEPLOYMENTS, QUICK_COMMANDS } from "@/features/cluster/data";
import { api } from "@/lib/api";
import { useIncidents } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import { useTheme } from "@/lib/stores/theme";
import type { UserRole } from "@/lib/types";

export const usePalette = create<{ isOpen: boolean; open: () => void; setOpen: (v: boolean) => void }>((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  setOpen: (isOpen) => set({ isOpen }),
}));

interface Item {
  group: string;
  label: string;
  hint: string;
  run: () => void | Promise<void>;
}

export function CommandPalette() {
  const { isOpen, setOpen } = usePalette();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user, switchRole, logout } = useAuth();
  const toggleTheme = useTheme((s) => s.toggle);
  const { data: incidents } = useIncidents();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!usePalette.getState().isOpen);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  const items: Item[] = [
    ...NAV.filter((n) => !n.adminOnly || can.admin(user)).map((n) => ({
      group: "Pages",
      label: n.label,
      hint: n.hint,
      run: () => navigate(n.to),
    })),
    ...(incidents?.items ?? []).map((i) => ({
      group: "Incidents",
      label: `${i.id} ${i.service}`,
      hint: STATUS[i.status][0],
      run: () => navigate(`/incidents/${i.id}`),
    })),
    ...(can.act(user)
      ? [
          {
            group: "Actions",
            label: "Resync the twin with production",
            hint: "Twin",
            run: async () => {
              const r = await api.twin.resync();
              qc.invalidateQueries({ queryKey: ["twin"] });
              toast(`Twin resynced. Fidelity is now ${r.newTfs}.`, "ok");
            },
          },
        ]
      : []),
    { group: "Actions", label: "Switch between light and dark theme", hint: "Display", run: toggleTheme },
    ...(["admin", "approver", "viewer"] as UserRole[])
      .filter((r) => r !== user?.role)
      .map((r) => ({
        group: "Actions",
        label: `Preview the app as ${r}`,
        hint: "Role",
        run: async () => {
          await switchRole(r);
          toast(`You're now viewing Twyn as ${r}`);
        },
      })),
    {
      group: "Actions",
      label: "Sign out",
      hint: "Account",
      run: () => {
        logout();
        navigate("/login");
      },
    },
    ...(can.admin(user)
      ? [
          { group: "Cluster", label: "Open cluster console", hint: "cluster", run: () => navigate("/cluster?focus=console") },
          { group: "Cluster", label: "Show the twin cluster", hint: "cluster", run: () => navigate("/cluster?env=twin") },
          ...QUICK_COMMANDS.filter((c) => !c.startsWith("scale")).map((c) => ({
            group: "Cluster",
            label: `kubectl ${c}`,
            hint: "console",
            run: () => navigate(`/cluster?cmd=${encodeURIComponent(c)}`),
          })),
          ...DEPLOYMENTS.map((d) => ({
            group: "Cluster",
            label: `Inspect ${d.name}`,
            hint: "deployment",
            run: () => navigate(`/cluster?deploy=${d.name}`),
          })),
        ]
      : []),
  ];

  const groups = [...new Set(items.map((i) => i.group))];

  const run = (it: Item) => {
    setOpen(false);
    Promise.resolve(it.run()).catch((e) => toast(e instanceof Error ? e.message : "Action failed", "crit"));
  };

  return (
    <Dialog open={isOpen} onOpenChange={setOpen}>
      <DialogContent title="Command palette" description="Search pages, incidents and actions" bare>
        <Command label="Command palette" loop>
          <Command.Input
            autoFocus
            placeholder="Search pages, incidents and actions"
            className="w-full border-b border-line bg-transparent px-4 py-3.5 text-base outline-none placeholder:text-fg-3"
          />
          <Command.List className="max-h-[360px] overflow-auto py-1.5">
            <Command.Empty className="px-4 py-8 text-center text-fg-3">Nothing matches that search. Try a service name or an incident ID.</Command.Empty>
            {groups.map((g) => (
              <Command.Group
                key={g}
                heading={g}
                className="[&_[cmdk-group-heading]]:px-4 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12.5px] [&_[cmdk-group-heading]]:text-fg-3"
              >
                {items
                  .filter((i) => i.group === g)
                  .map((it) => (
                    <Command.Item
                      key={it.group + it.label}
                      value={`${it.group} ${it.label}`}
                      onSelect={() => run(it)}
                      className="flex cursor-pointer items-center gap-2.5 px-4 py-2 text-fg-2 transition-colors duration-100 data-[selected=true]:bg-raised data-[selected=true]:text-fg"
                    >
                      {it.label}
                      <span className="ml-auto truncate pl-4 text-xs text-fg-3">{it.hint}</span>
                    </Command.Item>
                  ))}
              </Command.Group>
            ))}
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
