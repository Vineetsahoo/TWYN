import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { Decision, DryRunResult, FixProposal, Incident, Promotion } from "./types";

export const useIncidents = () =>
  useQuery({ queryKey: ["incidents"], queryFn: () => api.incidents.list({ pageSize: 100 }), refetchInterval: 15000 });

export const useDecisions = (verdict?: string) =>
  useQuery({
    queryKey: ["decisions", verdict ?? "all"],
    queryFn: () => api.decisions.list({ verdict, pageSize: 100 }),
    refetchInterval: 15000,
  });

export const useTwinStatus = () =>
  useQuery({ queryKey: ["twin", "status"], queryFn: api.twin.status, refetchInterval: 10000 });

export const useTfsHistory = () => useQuery({ queryKey: ["twin", "history"], queryFn: () => api.twin.history(96) });

export const usePolicy = () => useQuery({ queryKey: ["policy"], queryFn: api.policies.get });

export const usePromotions = () => useQuery({ queryKey: ["promotions"], queryFn: () => api.promotions.list() });

/** Everything the UI needs to explain one incident: proposal, dry-run, decision and promotions. */
export interface IncidentBundle {
  incident: Incident;
  proposal: FixProposal | null;
  dryRun: DryRunResult | null;
  decision: Decision | null;
  promotions: Promotion[];
}

export async function fetchBundle(id: string): Promise<IncidentBundle> {
  const [incident, proposals] = await Promise.all([api.incidents.get(id), api.proposals.listForIncident(id)]);
  const proposal = proposals.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  if (!proposal) return { incident, proposal, dryRun: null, decision: null, promotions: [] };
  const mayHaveDryRun = proposal.twinnable && !["diagnosing", "proposal_ready", "dry_running"].includes(incident.status);
  const [dryRun, decisions] = await Promise.all([
    mayHaveDryRun ? api.proposals.dryRunResult(proposal.id) : Promise.resolve(null),
    api.decisions.list({ pageSize: 100 }),
  ]);
  const decision =
    decisions.items
      .filter((d) => d.proposalId === proposal.id)
      .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))[0] ?? null;
  const promotions = decision ? await api.promotions.list(decision.id) : [];
  return { incident, proposal, dryRun, decision, promotions };
}

export const useIncidentBundle = (id: string | undefined) =>
  useQuery({
    queryKey: ["incident", id],
    queryFn: () => fetchBundle(id!),
    enabled: !!id,
    refetchInterval: 10000,
  });
