# Twyn — On-Call Engineer Runbook

## 1. Handling Escalated Decisions

When an incident remediation is escalated, the **Approval Queue** in the dashboard will display a pending review item.

### Investigation Steps:
1. **Inspect Twin Fidelity Score (TFS):**
   - Check if $TFS < \tau$. Review which component has drifted (Traffic similarity, Config parity, or Data freshness).
   - If drift is transient (e.g. data sync delay), determine if the fix is still valid.
2. **Review Dry-Run Health Delta:**
   - Confirm that error rates, latency (p99), and restarts show negative or neutral trends.
   - If `outcome == "made_worse"`, immediately click **Reject** and state the observed degradation.
3. **Verify Twinnability:**
   - If the action involves external mutations (emails, third-party API calls), confirm manual checks before promoting.

### Actions:
- **Approve:** Applies the verified fix immediately to the production cluster.
- **Reject:** Aborts the proposal; logs required rationale in the audit trail.
- **Admin Override:** Bypasses safety gates with high-severity audit logging.

---

## 2. Emergency Rollback

If an applied fix causes unexpected production regression:
1. Open the incident or navigate to the relevant decision.
2. Under Promotions, select **Rollback**.
3. The Promotion Service will revert the deployment/manifest to the previous revision and confirm health recovery.
4. A linked rollback record is written to the audit log.
