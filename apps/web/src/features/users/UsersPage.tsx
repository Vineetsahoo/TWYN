import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Lock, Plus, UserCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip, Tag } from "@/components/ui/chip";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { Panel, Skeleton } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { PageHeader, QueryError } from "@/components/PageHeader";
import { api } from "@/lib/api";
import { can, useAuth } from "@/lib/stores/auth";
import type { ManagedUser, UserRole } from "@/lib/types";

const ROLES: UserRole[] = ["viewer", "approver", "admin"];
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const parseClusters = (s: string) =>
  s
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);

/** Shows a password once, with a copy button. It is never shown again. */
function OneTimePassword({ password, who, onClose }: { password: string; who: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Password for ${who}`} description="Copy it now and send it over a private channel. It won't be shown again.">
        <div className="flex items-center gap-2 px-5 py-4">
          <code data-testid="one-time-password" className="flex-1 rounded-lg border border-line bg-raised px-3 py-2 font-mono text-[14px] break-all">
            {password}
          </code>
          <Button
            size="icon"
            aria-label="Copy password"
            onClick={() =>
              navigator.clipboard?.writeText(password).then(
                () => toast("Copied", "ok"),
                () => toast("Copy failed; select the text instead", "warn"),
              )
            }
          >
            <Copy />
          </Button>
        </div>
        <DialogFooter>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreateUserDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (u: ManagedUser, pw: string | null) => void }) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<UserRole>("viewer");
  const [clusters, setClusters] = useState("prod-eu-1");
  const [sign, setSign] = useState<"generate" | "sso">("generate");
  const create = useMutation({
    mutationFn: () =>
      api.users.create({
        username: username.trim().toLowerCase(),
        displayName: displayName.trim() || username.trim(),
        role,
        clusters: parseClusters(clusters),
        generatePassword: sign === "generate",
      }),
    onSuccess: (r) => onCreated(r.user, r.password),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Add a user" description="They can sign in as soon as you share their password, or through single sign-on.">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="flex flex-col gap-3.5 px-5 py-4">
            <Field label="Username" hint="Lower case; an email address works">
              <Input value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
            </Field>
            <Field label="Display name">
              <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Dana Quinn" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Role">
                <Select value={role} onChange={(e) => setRole(e.target.value as UserRole)}>
                  {ROLES.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Clusters" hint="Comma separated, or * for all">
                <Input value={clusters} onChange={(e) => setClusters(e.target.value)} required />
              </Field>
            </div>
            <Field label="Sign-in">
              <Select value={sign} onChange={(e) => setSign(e.target.value as "generate" | "sso")}>
                <option value="generate">Generate a password</option>
                <option value="sso">Single sign-on only</option>
              </Select>
            </Field>
            {create.error && <p className="text-[13px] text-crit">{errText(create.error)}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={create.isPending}>
              Add user
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditUserDialog({ user, onClose, onPassword }: { user: ManagedUser; onClose: () => void; onPassword: (pw: string) => void }) {
  const qc = useQueryClient();
  const [displayName, setDisplayName] = useState(user.displayName);
  const [role, setRole] = useState<UserRole>(user.role);
  const [clusters, setClusters] = useState(user.clusters.join(", "));
  const done = () => qc.invalidateQueries({ queryKey: ["users"] });
  const save = useMutation({
    mutationFn: () => api.users.update(user.id, { displayName: displayName.trim(), role, clusters: parseClusters(clusters) }),
    onSuccess: () => {
      done();
      toast(`Saved ${user.username}`, "ok");
      onClose();
    },
  });
  const toggle = useMutation({
    mutationFn: () => api.users.update(user.id, { active: !user.active }),
    onSuccess: () => {
      done();
      toast(user.active ? `${user.username} is deactivated and signed out` : `${user.username} can sign in again`, "ok");
      onClose();
    },
  });
  const reset = useMutation({
    mutationFn: () => api.users.resetPassword(user.id, { generate: true }),
    onSuccess: (r) => {
      onClose();
      if (r.password) onPassword(r.password);
    },
  });
  const err = save.error ?? toggle.error ?? reset.error;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Edit ${user.username}`} description="Changes apply at once, on every session the user has open.">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="flex flex-col gap-3.5 px-5 py-4">
            <Field label="Display name">
              <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Role">
                <Select value={role} onChange={(e) => setRole(e.target.value as UserRole)}>
                  {ROLES.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Clusters" hint="Comma separated, or * for all">
                <Input value={clusters} onChange={(e) => setClusters(e.target.value)} required />
              </Field>
            </div>
            <div className="flex flex-wrap gap-2 border-t border-line pt-3.5">
              <Button type="button" size="sm" onClick={() => reset.mutate()} disabled={reset.isPending}>
                <KeyRound />
                Reset password
              </Button>
              <Button type="button" size="sm" variant={user.active ? "danger" : "default"} onClick={() => toggle.mutate()} disabled={toggle.isPending}>
                {user.active ? "Deactivate" : "Reactivate"}
              </Button>
            </div>
            <p className="text-[12.5px] text-fg-3">Resetting the password or deactivating signs the user out everywhere.</p>
            {err && <p className="text-[13px] text-crit">{errText(err)}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function UsersPage() {
  const { user: me } = useAuth();
  const users = useQuery({ queryKey: ["users"], queryFn: api.users.list, enabled: can.admin(me) });
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ManagedUser | null>(null);
  const [shown, setShown] = useState<{ who: string; password: string } | null>(null);

  if (!can.admin(me))
    return (
      <div className="mx-auto mt-[8vh] flex max-w-[560px] flex-col items-center gap-3 text-center">
        <Lock className="size-7" />
        <h1 className="text-xl font-semibold">Users are managed by admins</h1>
        <p className="text-fg-2">Ask an admin to add someone, change a role or reset a password. You can change your own password with the key button beside your name.</p>
      </div>
    );

  return (
    <>
      <PageHeader
        title="Users"
        description="Who can sign in, what they can do, and which clusters they see."
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus />
            Add user
          </Button>
        }
      />
      {users.error && <QueryError error={users.error} />}
      <Panel className="overflow-x-auto">
        {users.data ? (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[13px] text-fg-3">
                {["User", "Role", "Clusters", "Status", ""].map((h) => (
                  <th key={h} className="border-b border-line px-4 py-2.5 font-medium whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="text-[13.5px]">
              {users.data.map((u) => (
                <tr key={u.id} className={u.active ? undefined : "text-fg-3"}>
                  <td className="border-b border-line px-4 py-2.5">
                    <div className="font-medium">{u.displayName}</div>
                    <div className="font-mono text-[12.5px] text-fg-3">
                      {u.username}
                      {u.id === me?.id && " · you"}
                    </div>
                  </td>
                  <td className="border-b border-line px-4 py-2.5 capitalize">{u.role}</td>
                  <td className="border-b border-line px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {u.clusters.map((c) => (
                        <Tag key={c}>{c === "*" ? "all clusters" : c}</Tag>
                      ))}
                    </div>
                  </td>
                  <td className="border-b border-line px-4 py-2.5">{u.active ? <Chip tone="ok">Active</Chip> : <Chip>Deactivated</Chip>}</td>
                  <td className="border-b border-line px-4 py-2.5 text-right">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(u)} aria-label={`Edit ${u.username}`}>
                      <UserCog />
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Skeleton className="m-4 h-40" />
        )}
      </Panel>
      <p className="mt-3.5 text-[13px] text-fg-3">
        People who sign in through single sign-on are added here on their first sign-in, with the role their groups map to.
      </p>
      {creating && (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          onCreated={(u, pw) => {
            setCreating(false);
            qc.invalidateQueries({ queryKey: ["users"] });
            toast(`Added ${u.username}`, "ok");
            if (pw) setShown({ who: u.username, password: pw });
          }}
        />
      )}
      {editing && <EditUserDialog user={editing} onClose={() => setEditing(null)} onPassword={(pw) => setShown({ who: editing.username, password: pw })} />}
      {shown && <OneTimePassword who={shown.who} password={shown.password} onClose={() => setShown(null)} />}
    </>
  );
}
