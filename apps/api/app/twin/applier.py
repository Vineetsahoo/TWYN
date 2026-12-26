"""Applies approved fixes to the production cluster (``TWYN_TWIN_BACKEND=kube``).

Only the Promotion Service calls this, after the gate, the deployment lock and the audit entry.
It runs the same ``apply_action`` the twin was tested with, and adds what production needs:

- it refuses if production is no longer what the dry-run verified the fix against;
- it writes down how to undo the change, on the Deployment itself, *before* changing anything,
  so a rollback still works after the API restarts or from another replica;
- a fix that fails halfway is undone;
- a rollback refuses to overwrite a newer release.
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Optional

from app.models.incident import Incident
from app.models.promotion import Promotion
from app.models.proposal import ActionType, FixProposal
from app.twin.contracts import HealthSnapshot
from app.twin.kube import (
    KubeClients,
    KubeSettings,
    apply_action,
    digest,
    measure,
    replace_template,
    rollout_done,
    state_of,
    target_of,
    template_key,
    verified_state,
)
from app.twin.prometheus import PrometheusClient

logger = logging.getLogger(__name__)

# How to undo the latest fix, as JSON on the Deployment. One fix per deployment is kept: undoing
# an older one would also undo whatever came after it.
UNDO = "twyn.dev/undo"


class NotAppliedError(RuntimeError):
    """The change was refused, or could not be completed; the message says which."""


class KubeProductionApplier:
    def __init__(self, s: KubeSettings, clients: KubeClients) -> None:
        self.s, self.k = s, clients

    async def apply(self, proposal: FixProposal, incident: Optional[Incident]) -> None:
        change = await asyncio.to_thread(self._apply, proposal, incident)
        logger.info("Applied %s to %s: %s", proposal.id, self.s.prod_cluster, change)

    async def rollback(
        self, promotion: Promotion, proposal: FixProposal, incident: Optional[Incident]
    ) -> None:
        await asyncio.to_thread(self._rollback, proposal, incident)
        logger.info("Undid %s (%s) in %s", promotion.id, proposal.id, self.s.prod_cluster)

    # ── The synchronous parts, run in a worker thread ──

    def _target(self, proposal: FixProposal, incident: Optional[Incident]) -> tuple[str, str]:
        """The deployment to change, if it is one this Twyn manages."""
        if not proposal.action_payload.get("deployment"):
            raise NotAppliedError("actionPayload needs a 'deployment' to change production")
        name, ns = target_of(proposal, self.s.namespace)
        cluster = incident.cluster if incident else "an unknown cluster"
        if cluster != self.s.prod_cluster:
            raise NotAppliedError(
                f"incident is on {cluster}; this Twyn manages {self.s.prod_cluster}"
            )
        if ns != self.s.namespace:
            raise NotAppliedError(f"namespace {ns} is not managed by Twyn, only {self.s.namespace}")
        return name, ns

    def _apply(self, proposal: FixProposal, incident: Optional[Incident]) -> str:
        name, ns = self._target(proposal, incident)
        apps, core = self.k.apps(self.s.prod_cluster), self.k.core(self.s.prod_cluster)

        verified = self._verified(proposal, ns)
        if verified and verified != state_of(apps, core, proposal, ns):
            raise NotAppliedError(f"{name} has changed since the dry-run; run the dry-run again")

        dep = apps.read_namespaced_deployment(name, ns)
        previous_note = (dep.metadata.annotations or {}).get(UNDO)
        undo = self._undo_plan(apps, core, proposal, dep, ns)
        self._note(apps, name, ns, json.dumps(undo))
        try:
            change = apply_action(apps, core, proposal, ns)
            undo["left"] = self._fingerprint(apps, name, ns, undo)
            self._note(apps, name, ns, json.dumps(undo))
            return change
        except Exception as e:
            try:
                self._restore(apps, core, name, ns, undo)
                self._note(apps, name, ns, previous_note)
            except Exception as cleanup:
                logger.exception("Could not undo the failed fix %s", proposal.id)
                raise NotAppliedError(
                    f"{e}; undoing it failed too ({cleanup}), so {name} may be partly changed"
                ) from e
            raise

    def _rollback(self, proposal: FixProposal, incident: Optional[Incident]) -> None:
        name, ns = self._target(proposal, incident)
        apps, core = self.k.apps(self.s.prod_cluster), self.k.core(self.s.prod_cluster)
        dep = apps.read_namespaced_deployment(name, ns)
        undo = json.loads((dep.metadata.annotations or {}).get(UNDO) or "{}")
        if undo.get("proposal") != proposal.id:
            raise NotAppliedError(
                f"{name} has no undo record for {proposal.id}; a later fix replaced it"
            )
        if self._fingerprint(apps, name, ns, undo) != undo.get("left") or not self._config_is_ours(
            core, ns, undo
        ):
            raise NotAppliedError(
                f"{name} has changed since this fix; undoing it would lose that change"
            )
        self._restore(apps, core, name, ns, undo)
        try:
            self._note(apps, name, ns, None)
        except Exception as e:  # harmless: the record no longer matches, so it can't be reused
            logger.warning("Undo record of %s left on %s: %s", proposal.id, name, e)

    def _verified(self, proposal: FixProposal, ns: str) -> Optional[str]:
        """The state of production the twin verified this fix against, if it did.

        None when there was no dry-run or the twin is down. That must not block a fix: the gate
        only promotes right after a dry-run, so this is a human choosing to go without the twin.
        """
        try:
            return verified_state(self.k.core(self.s.twin_cluster), proposal.id, ns)
        except Exception as e:
            logger.warning("Can't check what the twin verified for %s: %s", proposal.id, e)
            return None

    @staticmethod
    def _undo_plan(apps: Any, core: Any, proposal: FixProposal, dep: Any, ns: str) -> dict:
        """What to put back. Only what the fix changes, so later scaling survives an undo."""
        undo: dict[str, Any] = {"proposal": proposal.id}
        if proposal.action_type == ActionType.SCALE:
            undo["replicas"] = dep.spec.replicas
            return undo
        undo["template"] = apps.api_client.sanitize_for_serialization(dep.spec.template)
        name, new = (proposal.action_payload.get(k) for k in ("configMap", "data"))
        if proposal.action_type == ActionType.PATCH_CONFIG and name and isinstance(new, dict):
            old = core.read_namespaced_config_map(name, ns).data or {}
            undo["config"] = {
                "name": name,
                "old": {k: old.get(k) for k in new},  # None: the key did not exist
                "new": {k: str(v) for k, v in new.items()},
            }
        return undo

    @staticmethod
    def _restore(apps: Any, core: Any, name: str, ns: str, undo: dict[str, Any]) -> None:
        if "replicas" in undo:
            body = {"spec": {"replicas": undo["replicas"]}}
            apps.patch_namespaced_deployment_scale(name, ns, body)
            return
        if config := undo.get("config"):  # first: the restored pods read it when they start
            core.patch_namespaced_config_map(config["name"], ns, {"data": config["old"]})
        replace_template(apps, name, ns, undo["template"])

    @staticmethod
    def _fingerprint(apps: Any, name: str, ns: str, undo: dict[str, Any]) -> str:
        """The part of the deployment the fix changed, to notice if someone changes it later."""
        dep = apps.read_namespaced_deployment(name, ns)
        if "replicas" in undo:
            return digest(dep.spec.replicas)
        return digest(template_key(apps.api_client.sanitize_for_serialization(dep.spec.template)))

    @staticmethod
    def _config_is_ours(core: Any, ns: str, undo: dict[str, Any]) -> bool:
        """Every key the fix set is still as it left it, or already put back by an earlier try."""
        config = undo.get("config")
        if not config:
            return True
        now = core.read_namespaced_config_map(config["name"], ns).data or {}
        return all(now.get(k) in (v, config["old"][k]) for k, v in config["new"].items())

    @staticmethod
    def _note(apps: Any, name: str, ns: str, value: Optional[str]) -> None:
        apps.patch_namespaced_deployment(name, ns, {"metadata": {"annotations": {UNDO: value}}})


class KubeProductionHealth:
    """Reads the same health signals as a dry-run, from production and its own Prometheus."""

    def __init__(
        self, s: KubeSettings, clients: KubeClients, prod_prom: Optional[PrometheusClient] = None
    ) -> None:
        self.s, self.k, self.prom = s, clients, prod_prom

    async def sample(self, proposal: FixProposal) -> tuple[HealthSnapshot, bool]:
        name, ns = target_of(proposal, self.s.namespace)
        h, dep = await measure(self.k, self.s, self.s.prod_cluster, self.prom, name, ns)
        return h, rollout_done(dep)
