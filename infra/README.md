# Twyn Infrastructure & Deployment Manifests

This directory contains Infrastructure-as-Code (IaC) templates, Kubernetes manifests, and observability configurations specified in PRD §10:

```
infra/
├── terraform/               # Cluster provisioning (AWS EKS / GCP GKE)
│   ├── modules/             # Reusable k8s-cluster, networking, and observability modules
│   └── environments/        # Environment configurations (production, twin, staging)
├── k8s/                     # Kustomize base and environment overlays
│   ├── base/                # Core application manifests and NetworkPolicies
│   └── overlays/            # Production and Twin cluster-specific overlays
├── argo/                    # GitOps deployment sync manifests
├── chaos/                   # Chaos engineering fault-injection scenarios (pod-kill, latency)
└── observability/           # Prometheus, Grafana, and Loki configs for drift monitoring
```
