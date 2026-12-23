import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useIncidents } from "@/lib/queries";
import { type ApiCluster, CLUSTER_NAME, type ClusterSnapshot, type Env, liveSnapshot, previewSnapshot } from "./data";

async function fetchCluster(env: Env): Promise<{ data: ApiCluster; names: Record<Env, string> } | null> {
  const clusters = await api.clusters.list();
  const prod = clusters.find((c) => c.role === "prod");
  const twin = clusters.find((c) => c.role === "twin" && (!prod || c.twinOf === prod.name));
  const cluster = env === "prod" ? prod : twin;
  if (!cluster) return null;
  const peer = env === "prod" ? twin : prod;
  const [nodes, deployments, pods, events, peerDeployments] = await Promise.all([
    api.clusters.nodes(cluster.name),
    api.clusters.deployments(cluster.name),
    api.clusters.pods(cluster.name),
    api.clusters.events(cluster.name),
    peer ? api.clusters.deployments(peer.name).catch(() => []) : Promise.resolve([]),
  ]);
  return {
    data: { cluster, nodes, deployments, pods, events, peerDeployments },
    names: { prod: prod?.name ?? CLUSTER_NAME.prod, twin: twin?.name ?? CLUSTER_NAME.twin },
  };
}

/**
 * One cluster as the page shows it: live from /api/v1/clusters, or the preview inventory
 * when that API isn't reachable (older backend, no permission, network error).
 */
export function useClusterSnapshot(env: Env): {
  snap: ClusterSnapshot;
  names: Record<Env, string>;
  isLoading: boolean;
  error: Error | null;
} {
  const incidents = useIncidents();
  const q = useQuery({
    queryKey: ["clusters", env],
    queryFn: () => fetchCluster(env),
    refetchInterval: 10000,
    retry: 1,
  });
  const items = incidents.data?.items ?? [];
  if (q.data) return { snap: liveSnapshot(env, q.data.data, items), names: q.data.names, isLoading: false, error: null };
  return {
    snap: previewSnapshot(env, items),
    names: CLUSTER_NAME,
    isLoading: q.isLoading,
    error: q.error,
  };
}
