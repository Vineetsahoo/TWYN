# Twyn documentation

| Area | Document | What it covers |
|---|---|---|
| Product | [prd.md](product/prd.md) | Product requirements: goals, users, data models, API, edge cases, rollout |
| Product | [architecture.md](product/architecture.md) | Components, Twin Fidelity Score, decision gate, isolation model |
| Product | [api-spec.md](product/api-spec.md) | REST endpoints under `/api/v1` and WebSocket events |
| Team | [work-split.md](team/work-split.md) | Who owns what across three people, shared interfaces, phases and working rules |
| Team | [testing.md](team/testing.md) | What each test suite covers, how to run it, and the confirmed bugs still open |
| Operations | [control-plane.md](ops/control-plane.md) | Running the API on Postgres and Redis; auth, the Promotion Service, locks, SLA paging, the agent interface |
| Operations | [runbook.md](ops/runbook.md) | On-call: reviewing escalations, approving, rejecting, rolling back |
| Design | [style-preview.html](design/style-preview.html) | Colour palette, type and style rules (dark and light) |
| Design | [prototype.html](design/prototype.html) | Clickable prototype of the whole app; open it in a browser |
| Reports | [Twyn_Project_Status_And_Recommendations.pdf](reports/Twyn_Project_Status_And_Recommendations.pdf) | Status report and roadmap; regenerate with `scripts/reports/generate_status_pdf.py` |
