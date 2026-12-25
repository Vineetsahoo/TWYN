"""FastAPI dependencies: current user, WebSocket user, role checks and cluster scoping."""

from __future__ import annotations

from typing import Optional

from fastapi import Depends, HTTPException, WebSocket, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.security import decode_token, token_id, token_issued_at
from app.db.store import store
from app.models.auth import User, UserRole
from app.models.decision import Decision
from app.models.incident import Incident
from app.models.promotion import Promotion
from app.models.proposal import FixProposal

security = HTTPBearer()

ALL_CLUSTERS = "*"


def user_from_token(token: str) -> User:
    """Validate a bearer token: signature, expiry, not logged out, user still exists."""
    data = decode_token(token)
    jti, _ = token_id(token)
    if not jti or store.is_token_revoked(jti):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session has ended; sign in again")
    user = store.get_user(data.sub)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "User not found")
    if not store.is_user_active(user.id):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "This account is deactivated")
    if token_issued_at(token) < store.sessions_valid_after(user.id):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session has ended; sign in again")
    return user


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
) -> User:
    return user_from_token(credentials.credentials)


async def get_ws_user(websocket: WebSocket) -> Optional[User]:
    """The user behind ``?token=...`` on a WebSocket, or None if it is missing or invalid."""
    token = websocket.query_params.get("token")
    if not token:
        return None
    try:
        return user_from_token(token)
    except HTTPException:
        return None


def require_role(*roles: UserRole):
    """Dependency factory: require the user to have one of the given roles."""

    async def _check(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Required role: {', '.join(r.value for r in roles)}",
            )
        return user

    return _check


# ── Cluster scoping ──
# Users see only incidents (and everything hanging off them) on their own clusters.
# A missing object and a forbidden one both answer 404, so ids on other clusters don't leak.


def permitted_clusters(user: User) -> Optional[list[str]]:
    """The clusters a user may see, or None for every cluster."""
    return None if ALL_CLUSTERS in user.clusters else list(user.clusters)


def can_see_cluster(user: User, cluster: str) -> bool:
    allowed = permitted_clusters(user)
    return allowed is None or cluster in allowed


def _not_found(kind: str, id_: str) -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, f"{kind} {id_} not found")


def visible_incident(user: User, incident_id: str) -> Incident:
    incident = store.get_incident(incident_id)
    if not incident or not can_see_cluster(user, incident.cluster):
        raise _not_found("Incident", incident_id)
    return incident


def visible_proposal(user: User, proposal_id: str) -> tuple[FixProposal, Optional[Incident]]:
    proposal = store.get_proposal(proposal_id)
    if not proposal:
        raise _not_found("Proposal", proposal_id)
    incident = store.get_incident(proposal.incident_id)
    if incident and not can_see_cluster(user, incident.cluster):
        raise _not_found("Proposal", proposal_id)
    return proposal, incident


def visible_decision(user: User, decision_id: str) -> Decision:
    decision = store.get_decision(decision_id)
    if not decision:
        raise _not_found("Decision", decision_id)
    try:
        visible_proposal(user, decision.proposal_id)
    except HTTPException:
        raise _not_found("Decision", decision_id)
    return decision


def visible_promotion(user: User, promotion_id: str) -> Promotion:
    promotion = store.get_promotion(promotion_id)
    if not promotion:
        raise _not_found("Promotion", promotion_id)
    try:
        visible_decision(user, promotion.decision_id)
    except HTTPException:
        raise _not_found("Promotion", promotion_id)
    return promotion


def visible_proposal_ids(user: User) -> Optional[set[str]]:
    """Ids of proposals on the user's clusters, or None if the user sees every cluster."""
    allowed = permitted_clusters(user)
    if allowed is None:
        return None
    incidents, _ = store.list_incidents(page=1, page_size=10**9, clusters=allowed)
    ids: set[str] = set()
    for i in incidents:
        ids.update(p.id for p in store.list_proposals_for_incident(i.id))
    return ids


def cluster_of_event(payload: dict) -> Optional[str]:
    """Best-effort cluster of a live-feed event, so the feed can be scoped per user."""
    if not isinstance(payload, dict):
        return None
    if isinstance(payload.get("cluster"), str):
        return payload["cluster"]
    incident_id = payload.get("incidentId")
    if not incident_id and str(payload.get("id", "")).startswith("inc-"):
        incident_id = payload["id"]
    proposal_id = payload.get("proposalId")
    decision_id = payload.get("decisionId")
    if not incident_id and not proposal_id and decision_id:
        d = store.get_decision(decision_id)
        proposal_id = d.proposal_id if d else None
    if not incident_id and proposal_id:
        p = store.get_proposal(proposal_id)
        incident_id = p.incident_id if p else None
    if incident_id:
        i = store.get_incident(incident_id)
        return i.cluster if i else None
    return None
