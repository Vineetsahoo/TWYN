import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip, Tag } from "@/components/ui/chip";
import { Field, Input, Select } from "@/components/ui/input";
import { Panel, PanelBody, PanelHeader, Skeleton } from "@/components/ui/panel";
import { toast } from "@/components/ui/toast";
import { PageHeader, QueryError } from "@/components/PageHeader";
import { api } from "@/lib/api";
import { useDecisions, usePolicy, useTwinStatus } from "@/lib/queries";
import { can, useAuth } from "@/lib/stores/auth";
import type { PolicyWeights } from "@/lib/types";
import { agoText, f2, f3 } from "@/lib/utils";

const ACTIONS = ["restart_pod", "rollback_deployment", "scale", "patch_config", "custom_script"];
const WEIGHT_ROWS: [keyof PolicyWeights, string][] = [
  ["traffic", "Traffic similarity"],
  ["configParity", "Config parity"],
  ["dataFreshness", "Data freshness"],
  ["stability", "Twin stability"],
];

export function PolicyPage() {
  const { data: policy, isLoading, error } = usePolicy();
  const history = useQuery({ queryKey: ["policy", "history"], queryFn: api.policies.history });
  const { data: decisions } = useDecisions();
  const { data: twin } = useTwinStatus();
  const { user } = useAuth();
  const admin = can.admin(user);
  const qc = useQueryClient();

  const [tau, setTau] = useState(0.8);
  const [weights, setWeights] = useState<PolicyWeights>({ traffic: 0.3, configParity: 0.3, dataFreshness: 0.2, stability: 0.2 });
  const [sla, setSla] = useState(15);
  const [nonTwin, setNonTwin] = useState<string[]>([]);
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!policy) return;
    setTau(policy.tfsThreshold);
    setWeights(policy.weights);
    setSla(policy.escalationSlaMinutes);
    setNonTwin(policy.nonTwinnableActionTypes);
  }, [policy]);

  const sum = WEIGHT_ROWS.reduce((s, [k]) => s + weights[k], 0);
  const decided = (decisions?.items ?? []).filter((d) => typeof d.decidedBy === "string");
  const wouldAuto = decided.filter((d) => d.tfsAtDecision >= tau).length;
  const dirty =
    !!policy &&
    (policy.tfsThreshold !== tau ||
      policy.escalationSlaMinutes !== sla ||
      JSON.stringify(policy.nonTwinnableActionTypes) !== JSON.stringify(nonTwin) ||
      WEIGHT_ROWS.some(([k]) => Math.abs(policy.weights[k] - weights[k]) > 1e-9));

  const save = useMutation({
    mutationFn: async () => {
      if (!policy) return;
      const why = reason.trim() || "Edited in Policy";
      if (policy.tfsThreshold !== tau) await api.policies.updateThreshold(tau, why);
      if (WEIGHT_ROWS.some(([k]) => Math.abs(policy.weights[k] - weights[k]) > 1e-9)) {
        const norm = Object.fromEntries(WEIGHT_ROWS.map(([k]) => [k, +(weights[k] / (sum || 1)).toFixed(3)])) as unknown as PolicyWeights;
        await api.policies.updateWeights(norm, why);
      }
      if (policy.escalationSlaMinutes !== sla || JSON.stringify(policy.nonTwinnableActionTypes) !== JSON.stringify(nonTwin))
        await api.policies.updateEscalationRules(sla, nonTwin, why);
    },
    onSuccess: () => {
      toast("Policy saved; a new version is in the history", "ok");
      setReason("");
      qc.invalidateQueries({ queryKey: ["policy"] });
      qc.invalidateQueries({ queryKey: ["twin"] });
      qc.invalidateQueries({ queryKey: ["audit"] });
    },
    onError: (e) => toast(e.message, "crit"),
  });

  if (error) return <QueryError error={error} />;
  if (isLoading || !policy) return <Skeleton className="h-96 w-full" />;

  return (
    <>
      <PageHeader
        title="Policy"
        description="The rules the decision gate applies. Every change is versioned and written to the audit trail."
        actions={!admin && <Chip>Read only: admins edit</Chip>}
      />
      <div className="grid grid-cols-2 gap-3.5 max-[1100px]:grid-cols-1">
        <Panel>
          <PanelHeader title="Threshold for automatic promotion">
            <span className="font-mono text-2xl">{f2(tau)}</span>
          </PanelHeader>
          <PanelBody>
            <input type="range" min={0.5} max={0.99} step={0.01} value={tau} disabled={!admin} onChange={(e) => setTau(+e.target.value)} aria-label="Threshold" className="w-full" />
            <div className="flex justify-between font-mono text-[12.5px] text-fg-3">
              <span>0.50</span>
              <span>0.99</span>
            </div>
            <p className="mt-3.5">
              At a threshold of {f2(tau)}, <b>{wouldAuto} of {decided.length}</b> past gate decisions had a trustworthy enough twin.
            </p>
            <p className="mt-2.5 text-[13px] text-fg-3">
              Twin fidelity is {f3(twin?.tfs)} right now, so a confirmed fix right now would{" "}
              {twin && twin.tfs >= tau ? <span className="text-ok">auto-promote</span> : <span className="text-warn">escalate</span>}.
            </p>
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="How fidelity is weighted">
            <span className={`font-mono text-[13px] ${Math.abs(sum - 1) > 0.001 ? "text-warn" : "text-fg-3"}`}>sum {f2(sum)}</span>
          </PanelHeader>
          <PanelBody>
            {WEIGHT_ROWS.map(([k, label]) => (
              <div key={k} className="mt-3 grid grid-cols-[150px_minmax(0,1fr)_54px] items-center gap-3 text-[13.5px] first:mt-0 max-sm:grid-cols-[110px_minmax(0,1fr)_54px]">
                <span>{label}</span>
                <input type="range" min={0} max={1} step={0.05} value={weights[k]} disabled={!admin} aria-label={`${label} weight`} onChange={(e) => setWeights({ ...weights, [k]: +e.target.value })} />
                <span className="text-right font-mono">{f2(weights[k])}</span>
              </div>
            ))}
            <p className="mt-2.5 text-[13px] text-fg-3">Weights are normalised to sum to 1 when saved.</p>
          </PanelBody>
        </Panel>
      </div>
      <div className="mt-3.5 grid grid-cols-2 gap-3.5 max-[1100px]:grid-cols-1">
        <Panel>
          <PanelHeader title="Escalation rules" />
          <PanelBody className="flex flex-col gap-4">
            <Field label="Approval SLA in minutes">
              <Input type="number" min={1} value={sla} disabled={!admin} onChange={(e) => setSla(Math.max(1, +e.target.value || 1))} className="max-w-36" />
            </Field>
            <div>
              <div className="mb-2 text-[13px] font-medium text-fg-3">Never auto-promote these action types</div>
              <div className="flex flex-wrap gap-1.5">
                {nonTwin.map((t) => (
                  <Tag key={t}>
                    {t}
                    {admin && (
                      <button onClick={() => setNonTwin(nonTwin.filter((x) => x !== t))} aria-label={`Remove ${t}`} className="text-fg-3 hover:text-fg">
                        <X className="size-3.5" />
                      </button>
                    )}
                  </Tag>
                ))}
              </div>
              {admin && (
                <Select value="" onChange={(e) => e.target.value && setNonTwin([...nonTwin, e.target.value])} aria-label="Add action type" className="mt-2.5">
                  <option value="">Add action type…</option>
                  {ACTIONS.filter((a) => !nonTwin.includes(a)).map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </Select>
              )}
            </div>
            {admin && (
              <div className="flex flex-col gap-2.5 border-t border-line pt-4">
                <Field label="Reason for this change">
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Tighten after a bad promotion" />
                </Field>
                <div className="flex gap-2">
                  <Button variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
                    Save as new version
                  </Button>
                  <Button
                    disabled={!dirty}
                    onClick={() => {
                      setTau(policy.tfsThreshold);
                      setWeights(policy.weights);
                      setSla(policy.escalationSlaMinutes);
                      setNonTwin(policy.nonTwinnableActionTypes);
                    }}
                  >
                    Discard changes
                  </Button>
                </div>
              </div>
            )}
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Version history" />
          {history.data
            ?.slice()
            .reverse()
            .map((v) => (
              <div key={v.version} className="grid grid-cols-[44px_minmax(0,1fr)_auto] gap-3 border-b border-line px-4 py-3 last:border-b-0">
                <span className="font-mono text-fg-3">v{v.version}</span>
                <div>
                  <div className="text-[13.5px]">{v.changeDescription}</div>
                  <div className="font-mono text-[12.5px] text-fg-3">
                    Threshold {f2(v.policy.tfsThreshold)}, approval target {v.policy.escalationSlaMinutes}m
                  </div>
                </div>
                <div className="text-right text-[13px] text-fg-3">
                  {v.changedBy}
                  <br />
                  {agoText(v.changedAt)}
                </div>
              </div>
            ))}
        </Panel>
      </div>
    </>
  );
}
