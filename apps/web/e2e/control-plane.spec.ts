import { expect, test } from "@playwright/test";
import { AGENT, API, apiToken, signIn, signedIn } from "./helpers";

test.describe.configure({ mode: "serial" });

test("a wrong password is refused", async ({ page }) => {
  await signIn(page, "approver", "not-the-password");
  await expect(page.getByText(/Invalid username or password/)).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test("signing out ends the session on the server", async ({ page, request }) => {
  await signedIn(page, "viewer");
  const token = await page.evaluate(() => localStorage.getItem("twyn_auth_token"));
  expect(token).toBeTruthy();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect
    .poll(async () => (await request.get(`${API}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).status())
    .toBe(401);
});

test("the agent's reasoning steps appear live", async ({ page, request }) => {
  const inc = await (
    await request.post(`${API}/api/v1/incidents`, { headers: AGENT, data: { service: "payment-service", cluster: "prod-eu-1", severity: "P2" } })
  ).json();
  await request.post(`${API}/api/v1/incidents/${inc.id}/diagnosis/steps`, {
    headers: AGENT,
    data: { action: "Read pod logs", observation: "OOMKilled x3", reasoning: "Memory limit too low" },
  });

  await signedIn(page, "approver");
  await page.goto(`/incidents/${inc.id}`);
  await expect(page.getByText("agent reasoning live")).toBeVisible();
  await expect(page.getByText("OOMKilled x3")).toBeVisible();

  // A new step shows up without reloading the page
  await request.post(`${API}/api/v1/incidents/${inc.id}/diagnosis/steps`, {
    headers: AGENT,
    data: { action: "Compared with last release", observation: "limit dropped from 512Mi to 128Mi", reasoning: "Bad config" },
  });
  await expect(page.getByText("limit dropped from 512Mi to 128Mi")).toBeVisible();

  // The proposal ends the live diagnosis
  await request.post(`${API}/api/v1/incidents/${inc.id}/proposals`, {
    headers: AGENT,
    data: { rootCause: "Memory limit cut in the last release", confidence: 0.86, actionType: "rollback_deployment", actionPayload: { deployment: "payment-service" } },
  });
  await expect(page.getByText("Memory limit cut in the last release")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run dry-run in twin" })).toBeVisible();
});

test("a dry-run runs in the background and the gate decides", async ({ page }) => {
  await signedIn(page, "approver");
  await page.goto("/incidents/inc-009");
  await page.getByRole("button", { name: "Run dry-run in twin" }).click();
  await expect(page.getByText(/Dry-run started in the twin/)).toBeVisible();
  // The fake twin confirms the fix and the TFS is above τ, so the gate promotes it
  await expect(page.getByRole("button", { name: "Run dry-run in twin" })).toBeHidden({ timeout: 20_000 });
  await expect(page.getByText(/auto-promoted|waiting for an approver/).first()).toBeVisible({ timeout: 20_000 });
});

test("an approver promotes an escalation through the Promotion Service", async ({ page, request }) => {
  await signedIn(page, "approver");
  await page.goto("/incidents/inc-002");
  await page.getByRole("button", { name: "Approve and promote" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Approve/ }).click();
  await expect(page.getByText(/Approved and promoted to production/)).toBeVisible();

  const token = await apiToken(request, "admin");
  const audit = await (await request.get(`${API}/api/v1/audit-log?entityType=promotion&pageSize=20`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const actions = audit.items.map((a: { action: string }) => a.action);
  expect(actions).toContain("promotion.started"); // written before production changed
  expect(actions).toContain("promotion.applied");
});

test("viewers cannot act", async ({ page }) => {
  await signedIn(page, "viewer");
  await page.goto("/incidents/inc-007");
  await expect(page.getByRole("button", { name: "Approve and promote" })).toBeDisabled();
});

test("the cluster explorer reads the cluster API", async ({ page }) => {
  await signedIn(page, "admin");
  await page.goto("/cluster");
  await expect(page.getByRole("heading", { name: "Cluster explorer" })).toBeVisible();
  await expect(page.getByText(/Preview: the cluster API/)).toBeHidden();
  await expect(page.getByText("read-only · cluster API")).toBeVisible();
  await page.getByLabel("Console command").fill("get nodes");
  await page.getByLabel("Console command").press("Enter");
  await expect(page.getByText(/ip-10-0-1-21/).first()).toBeVisible();
  await page.getByRole("button", { name: /Twin/ }).click();
  await expect(page.getByText("twin-node-a").first()).toBeVisible();
});

test("the twin view shows production and the twin side by side", async ({ page }) => {
  await signedIn(page, "viewer");
  await page.goto("/twin");
  await expect(page.getByRole("heading", { name: "Twin view" })).toBeVisible();
  await expect(page.getByRole("meter", { name: "Twin fidelity score" })).toBeVisible();
  const row = page.getByRole("button", { name: /payment-service/ }).first();
  await row.click();
  await expect(page.getByText("Parity checks")).toBeVisible();
  await page.getByRole("tab", { name: /Differences/ }).click();
  await expect(page.getByRole("heading", { name: "How the twin is kept safe" })).toBeVisible();
});

test("the twin can be seen as a service mesh and as a cluster map", async ({ page }) => {
  await signedIn(page, "viewer");
  await page.goto("/twin");
  await page.getByRole("tab", { name: "Service mesh" }).click();
  await page.getByRole("button", { name: /^order-gateway/ }).click();
  await expect(page.getByText("Called by")).toBeVisible();
  await page.getByRole("tab", { name: "Cluster map" }).click();
  await expect(page.getByText(/isolated network, no route to production/)).toBeVisible();
  await page.getByRole("button", { name: /Production/ }).click();
  await expect(page.getByText(/production network/)).toBeVisible();
});

test("the cluster opens as a 3D model and goes full screen", async ({ page }) => {
  await signedIn(page, "viewer");
  await page.goto("/twin?view=3d&side=twin");
  await expect(page.getByRole("img", { name: /3D model of twin-eu-1/ })).toBeVisible();
  await page.getByRole("button", { name: "Full screen" }).click();
  await expect(page.getByRole("button", { name: "Exit full screen" })).toBeVisible();
  await page.getByRole("button", { name: "Exit full screen" }).click();
  await expect(page.getByRole("button", { name: "Full screen" })).toBeVisible();
});

test("the 3D model lists the defects on the request path", async ({ page }) => {
  await signedIn(page, "viewer");
  await page.goto("/twin?view=3d&side=prod");
  const list = page.getByLabel("Defects", { exact: true }).and(page.locator("div"));
  await expect(list.getByText(/on the request path|No defects/)).toBeVisible();
});
