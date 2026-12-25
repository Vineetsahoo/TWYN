import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/stores/auth";

const MIN = 12;

/** Changes your own password. Every other session of yours ends; this one carries on with a fresh token. */
export function ChangePasswordDialog() {
  const adoptToken = useAuth((s) => s.adoptToken);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const mismatch = again.length > 0 && next !== again;
  const change = useMutation({
    mutationFn: () => api.auth.changePassword(current, next),
    onSuccess: async ({ accessToken }) => {
      await adoptToken(accessToken);
      setOpen(false);
      setCurrent("");
      setNext("");
      setAgain("");
      toast("Password changed. Your other sessions were signed out.", "ok");
    },
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="icon" variant="ghost" className="size-8" aria-label="Change password" title="Change password">
          <KeyRound />
        </Button>
      </DialogTrigger>
      <DialogContent title="Change your password" description="Accounts that sign in through single sign-on change their password with the provider.">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!mismatch) change.mutate();
          }}
        >
          <div className="flex flex-col gap-3.5 px-5 py-4">
            <Field label="Current password">
              <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
            </Field>
            <Field label="New password" hint={`At least ${MIN} characters`}>
              <Input type="password" autoComplete="new-password" minLength={MIN} value={next} onChange={(e) => setNext(e.target.value)} required />
            </Field>
            <Field label="New password again">
              <Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} aria-invalid={mismatch} required />
            </Field>
            {mismatch && <p className="text-[13px] text-crit">The new passwords don't match.</p>}
            {change.error && <p className="text-[13px] text-crit">{change.error instanceof Error ? change.error.message : "Couldn't change the password"}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={change.isPending || mismatch}>
              Change password
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
