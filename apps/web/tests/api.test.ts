import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, setAuthToken, UNAUTHORIZED_EVENT } from "@/lib/api";
import { fetchBundle } from "@/lib/queries";
import { decision, incident, proposal } from "./builders";

const reply = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, statusText: "S" });
let sent: { url: URL; init: RequestInit }[] = [];
const serve = (handler: (path: string) => Response) =>
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url: new URL(url), init });
    return handler(new URL(url).pathname);
  });
const signedOut = () => {
  const seen = vi.fn();
  window.addEventListener(UNAUTHORIZED_EVENT, seen, { once: true });
  return seen;
};

beforeEach(() => {
  sent = [];
  setAuthToken("tok");
});

describe("API client", () => {
  it("sends the token, a JSON body and only the filters that are set", async () => {
    serve(() => reply(200, {}));
    await api.decisions.reject("d1", "too risky");
    await api.incidents.list({ status: "promoted", severity: "", page: 2 });
    const h = new Headers(sent[0].init.headers);
    expect(h.get("Authorization")).toBe("Bearer tok");
    expect(h.get("Content-Type")).toBe("application/json");
    expect(sent[0].init.body).toBe('{"reason":"too risky"}');
    expect(sent[1].url.search).toBe("?status=promoted&page=2");
  });
  it.each([
    [409, { detail: "busy" }, "busy"],
    [422, { detail: [{ msg: "bad" }] }, '[{"msg":"bad"}]'],
    [502, "<html>", "502 S"],
  ])("turns a %i into a readable error", async (status, body, message) => {
    serve(() => reply(status, body));
    await expect(api.policies.get()).rejects.toMatchObject({ status, message });
  });
  it("says so when the API can't be reached", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("network");
    });
    await expect(api.policies.get()).rejects.toMatchObject({ status: 0, message: expect.stringContaining("Cannot reach") });
  });
  it("ends the session on a 401, but not for a wrong password", async () => {
    serve(() => reply(401, { detail: "no" }));
    let seen = signedOut();
    await expect(api.auth.login("a", "b")).rejects.toBeInstanceOf(ApiError);
    expect(seen).not.toHaveBeenCalled();
    seen = signedOut();
    await expect(api.auth.me()).rejects.toBeInstanceOf(ApiError);
    expect(seen).toHaveBeenCalledOnce();
  });
  it("treats a missing dry-run as none, and nothing else", async () => {
    serve(() => reply(404, { detail: "none" }));
    await expect(api.proposals.dryRunResult("p")).resolves.toBeNull();
    serve(() => reply(500, {}));
    await expect(api.proposals.dryRunResult("p")).rejects.toBeInstanceOf(ApiError);
  });
});

describe("incident bundle", () => {
  it("uses the newest proposal and its newest decision", async () => {
    const page = [
      decision({ id: "old", proposalId: "p2", decidedAt: "2026-01-01T00:00:00Z" }),
      decision({ id: "new", proposalId: "p2", decidedAt: "2026-01-02T00:00:00Z" }),
      decision({ id: "other", proposalId: "p1", decidedAt: "2026-01-03T00:00:00Z" }),
    ];
    serve((path) => {
      if (path.endsWith("/incidents/inc-1")) return reply(200, incident({ status: "promoted" }));
      if (path.endsWith("/inc-1/proposals")) return reply(200, [proposal({ id: "p1" }), proposal({ id: "p2", createdAt: "2026-01-02T00:00:00Z" })]);
      if (path.endsWith("/dry-run-result")) return reply(404, {});
      if (path.endsWith("/decisions")) return reply(200, { items: page });
      return reply(200, []);
    });
    const b = await fetchBundle("inc-1");
    expect([b.proposal?.id, b.decision?.id, b.dryRun]).toEqual(["p2", "new", null]);
    expect(sent.at(-1)?.url.search).toBe("?decisionId=new");
  });
  it("asks for nothing more while there is no proposal", async () => {
    serve((path) => reply(200, path.endsWith("/proposals") ? [] : incident()));
    expect(await fetchBundle("inc-1")).toMatchObject({ proposal: null, decision: null, promotions: [] });
    expect(sent).toHaveLength(2);
  });
});
