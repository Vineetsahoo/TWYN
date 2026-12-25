import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const API = "http://localhost:8765";
export const DEMO_PASSWORD = process.env.TWYN_DEMO_PASSWORD ?? "demo-password";
export const AGENT = { "X-Twyn-Agent-Token": "e2e-agent-token" };

export async function signIn(page: Page, username: string, password = DEMO_PASSWORD) {
  await page.goto("/login");
  const user = page.getByLabel(/username/i);
  await user.fill(username);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

export async function signedIn(page: Page, username: string) {
  await signIn(page, username);
  await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });
}

export async function apiToken(request: APIRequestContext, username: string) {
  const res = await request.post(`${API}/api/v1/auth/login`, { data: { username, password: DEMO_PASSWORD } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).accessToken as string;
}

const bearer = async (request: APIRequestContext, username: string) => ({ Authorization: `Bearer ${await apiToken(request, username)}` });

/** Call the API as a user and return the JSON body. */
export async function callApi(request: APIRequestContext, username: string, method: "get" | "post" | "put", path: string, data?: unknown) {
  const res = await request[method](`${API}/api/v1${path}`, { headers: await bearer(request, username), data });
  expect(res.ok(), `${method} ${path}: ${res.status()}`).toBeTruthy();
  return res.json();
}

/**
 * A new incident whose fix the gate has already decided on. A `scale` is confirmed by the fake
 * twin and promoted; a `custom_script` can't be twin-tested, so it waits for a human.
 */
export async function decidedIncident(request: APIRequestContext, actionType: "scale" | "custom_script", service: string) {
  const inc = await (await request.post(`${API}/api/v1/incidents`, { headers: AGENT, data: { service, cluster: "prod-eu-1", severity: "P2" } })).json();
  const prop = await (
    await request.post(`${API}/api/v1/incidents/${inc.id}/proposals`, {
      headers: AGENT,
      data: { rootCause: `Cause of ${service}`, confidence: 0.9, actionType, actionPayload: { deployment: service, targetReplicas: 4 } },
    })
  ).json();
  await callApi(request, "approver", "post", `/proposals/${prop.id}/dry-run?wait=true`);
  return callApi(request, "approver", "get", `/incidents/${inc.id}`) as Promise<{ id: string; status: string }>;
}
