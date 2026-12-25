import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { AGENT, callApi, decidedIncident, signedIn, signIn } from "./helpers";

const PAGES: [path: string, heading: string][] = [
  ["/", "Overview"],
  ["/incidents", "Incidents"],
  ["/incidents/inc-001", "payment-service"],
  ["/approvals", "Approval queue"],
  ["/twin", "Twin view"],
  ["/twin/fidelity", "Twin fidelity"],
  ["/audit", "Audit trail"],
  ["/policy", "Policy"],
  ["/metrics", "Metrics"],
  ["/cluster", "Cluster explorer"],
  ["/users", "Users"],
];
const ADMIN_ONLY: Record<string, string> = { "/cluster": "Cluster explorer is for admins", "/users": "Users are managed by admins" };

/** Uncaught errors, console errors and failed API calls while the page is used. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`uncaught: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
  page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  return problems;
}
const h1 = (page: Page) => page.getByRole("heading", { level: 1 });

test.describe("every page", () => {
  for (const role of ["admin", "approver", "viewer"]) {
    test(`loads without errors for the ${role}`, async ({ page }) => {
      await signedIn(page, role);
      const problems = watch(page);
      for (const [path, heading] of PAGES) {
        await page.goto(path);
        await expect(h1(page)).toContainText((role !== "admin" && ADMIN_ONLY[path]) || heading);
        await expect(page.getByText("Cannot reach the Twyn API")).toHaveCount(0);
        await page.waitForLoadState("networkidle");
      }
      expect(problems).toEqual([]);
    });
  }

  test("fits a phone screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signedIn(page, "admin");
    for (const [path, heading] of PAGES) {
      await page.goto(path);
      await expect(h1(page)).toContainText(heading);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
    }
  });

  test("shows a not-found page for an unknown address", async ({ page }) => {
    await signedIn(page, "viewer");
    await page.goto("/no-such-page");
    await expect(page.getByText(/not found|doesn't exist|no page/i).first()).toBeVisible();
  });
});

test.describe("session", () => {
  test("a deep link survives signing in", async ({ page }) => {
    await page.goto("/audit");
    await expect(page).toHaveURL(/\/login/);
    await page.getByLabel(/username/i).fill("viewer");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/audit$/);
  });

  test("a session ended elsewhere signs this tab out", async ({ page, request }) => {
    await signedIn(page, "viewer");
    await expect(page.getByRole("status").filter({ hasText: "Live" })).toBeVisible();
    const token = await page.evaluate(() => localStorage.getItem("twyn_auth_token"));
    await request.post("http://localhost:8765/api/v1/auth/logout", { headers: { Authorization: `Bearer ${token}` } });
    await expect(page).toHaveURL(/\/login/);
  });

  test("an unreachable API is explained on the sign-in page", async ({ page }) => {
    await page.route("**/api/v1/auth/login", (r) => r.abort());
    await signIn(page, "viewer");
    await expect(page.getByRole("alert")).toContainText("Cannot reach the Twyn API");
  });

  test("previewing as another role changes what the user can do", async ({ page }) => {
    await signedIn(page, "admin");
    const roles = page.getByRole("group", { name: "View as role" });
    await roles.getByRole("button", { name: "viewer" }).click();
    await expect(roles.getByRole("button", { name: "viewer" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("link", { name: "Policy" }).click();
    await expect(page.getByText("Read only: admins edit")).toBeVisible();
    await expect(page.getByLabel("Threshold", { exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Save as new version" })).toHaveCount(0);
  });
});

test.describe("human decisions", () => {
  test("rejecting needs a reason and applies nothing", async ({ page, request }) => {
    const inc = await decidedIncident(request, "custom_script", "reject-svc");
    expect(inc.status).toBe("awaiting_approval");
    await signedIn(page, "approver");
    await page.goto(`/incidents/${inc.id}`);
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Reject" })).toBeDisabled();
    await dialog.getByLabel(/Reason/).fill("Touches the mail queue");
    await dialog.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByText(/Rejected; nothing was applied/)).toBeVisible();
    await expect(page.getByText("Rejected by Jordan Rivera (On-Call): Touches the mail queue")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve and promote" })).toHaveCount(0);
  });

  test("the approval queue empties as fixes are decided", async ({ page, request }) => {
    await decidedIncident(request, "custom_script", "queue-svc");
    await signedIn(page, "approver");
    await page.goto("/approvals");
    const cause = page.getByText("Cause of queue-svc");
    await expect(cause).toBeVisible();
    // The closest box around the cause that also holds its buttons
    const card = cause.locator("xpath=ancestor::*[.//button[contains(., 'Approve and promote')]][1]");
    await expect(card.getByText("skipped (non-twinnable)")).toBeVisible();
    await expect(page.getByRole("button", { name: "Admin override" })).toHaveCount(0);
    await card.getByRole("button", { name: "Approve and promote" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve and promote" }).click();
    await expect(page.getByText(/approved and promoted/)).toBeVisible();
    await expect(cause).toHaveCount(0);
  });

  test("an admin can override, and it stands out in the audit trail", async ({ page, request }) => {
    const inc = await decidedIncident(request, "custom_script", "override-svc");
    await signedIn(page, "admin");
    await page.goto(`/incidents/${inc.id}`);
    await page.getByRole("button", { name: "Admin override" }).click();
    await page.getByRole("dialog").getByLabel(/Justification/).fill("Verified by hand");
    await page.getByRole("dialog").getByRole("button", { name: "Override and promote" }).click();
    await expect(page.getByText(/Promoted by admin override/)).toBeVisible();
    await page.goto("/audit");
    await page.getByRole("button", { name: "decision", exact: true }).click();
    await expect(page.getByText("decision.admin_override").first()).toBeVisible();
  });

  test("an applied fix can be rolled back once", async ({ page, request }) => {
    const inc = await decidedIncident(request, "scale", "rollback-svc");
    expect(inc.status).toBe("promoted");
    await signedIn(page, "approver");
    await page.goto(`/incidents/${inc.id}`);
    await page.getByRole("button", { name: "Roll back" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Roll back" }).click();
    await expect(page.getByText("Applied, then rolled back")).toBeVisible();
    await expect(page.getByRole("button", { name: "Roll back" })).toHaveCount(0);
  });

  test("a refused action says why", async ({ page, request }) => {
    const inc = await decidedIncident(request, "custom_script", "busy-svc");
    await signedIn(page, "approver");
    await page.goto(`/incidents/${inc.id}`);
    await page.route("**/approve", (r) => r.fulfill({ status: 409, headers: { "access-control-allow-origin": "*" }, json: { detail: "being changed by fix:other" } }));
    await page.getByRole("button", { name: "Approve and promote" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve and promote" }).click();
    await expect(page.getByText("being changed by fix:other")).toBeVisible();
  });
});

test.describe("incidents", () => {
  test("filters narrow the list", async ({ page }) => {
    await signedIn(page, "viewer");
    await page.goto("/incidents");
    await expect(page.getByRole("button", { name: "Simulate alert" })).toHaveCount(0);
    await page.getByLabel("Search incidents").fill("billing");
    await expect(page.getByText("inc-006")).toBeVisible();
    await expect(page.getByText("inc-001")).toHaveCount(0);
    await page.getByLabel("Severity").selectOption("P4");
    await expect(page.getByText("inc-006")).toHaveCount(0);
  });

  test("a new incident appears without a reload, and can be cancelled", async ({ page, request }) => {
    await signedIn(page, "approver");
    await page.goto("/incidents");
    await expect(page.getByRole("status").filter({ hasText: "Live" })).toBeVisible();
    const inc = await (await request.post("http://localhost:8765/api/v1/incidents", { headers: AGENT, data: { service: "live-svc", cluster: "prod-eu-1" } })).json();
    await page.getByText(inc.id).first().click();
    await page.getByRole("button", { name: "Cancel remediation" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel remediation" }).click();
    await expect(page.getByText(/Remediation cancelled/)).toBeVisible();
    expect((await callApi(request, "approver", "get", `/incidents/${inc.id}`)).status).toBe("rejected");
  });
});

test.describe("govern", () => {
  test("a policy change is saved as a new version", async ({ page, request }) => {
    const before = await callApi(request, "admin", "get", "/policies");
    await signedIn(page, "admin");
    await page.goto("/policy");
    const save = page.getByRole("button", { name: "Save as new version" });
    await expect(save).toBeDisabled();
    await page.getByLabel("Threshold", { exact: true }).fill("0.9");
    await page.getByLabel("Approval SLA in minutes").fill("20");
    await page.getByLabel("Reason for this change").fill("Tighten for the demo");
    await save.click();
    await expect(page.getByText(/Policy saved/)).toBeVisible();
    await expect(page.getByText(/Threshold changed to 0.90: Tighten for the demo/)).toBeVisible();
    expect(await callApi(request, "admin", "get", "/policies")).toMatchObject({ tfsThreshold: 0.9, escalationSlaMinutes: 20 });
    // The server is shared by every test: put the policy back.
    await callApi(request, "admin", "put", "/policies/tfs-threshold", { tfsThreshold: before.tfsThreshold });
    await callApi(request, "admin", "put", "/policies/escalation-rules", {
      escalationSlaMinutes: before.escalationSlaMinutes,
      nonTwinnableActionTypes: before.nonTwinnableActionTypes,
    });
  });

  test("the audit trail filters, expands and exports", async ({ page }) => {
    await signedIn(page, "viewer");
    await page.goto("/audit");
    await page.getByRole("button", { name: "policy change" }).click();
    await page.locator("summary").first().click();
    await expect(page.getByText("tfsThreshold").first()).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export CSV" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^twyn-audit-.*\.csv$/);
    const rows = (await readFile(await download.path(), "utf8")).trim().split(/\r?\n/);
    expect(rows[0]).toBe("id,entityType,entityId,actor,action,timestamp");
    expect(rows.slice(1).every((r) => r.includes(",policy_change,"))).toBe(true);
  });
});

test.describe("twin and shell", () => {
  test("resyncing the twin reports the new score; viewers can't", async ({ page }) => {
    await signedIn(page, "approver");
    await page.goto("/twin/fidelity");
    await page.getByRole("button", { name: "Resync now" }).click();
    await expect(page.getByText(/Twin resynced with production. Fidelity is now 0\.\d+/)).toBeVisible();
    await page.getByRole("group", { name: "View as role" }).getByRole("button", { name: "viewer" }).click();
    await expect(page.getByRole("button", { name: "Resync now" })).toHaveCount(0);
  });

  test("the cluster console refuses to change anything", async ({ page }) => {
    await signedIn(page, "admin");
    await page.goto("/cluster");
    await expect(page.getByText("read-only · cluster API")).toBeVisible();
    await page.getByLabel("Console command").fill("kubectl delete pod x");
    await page.getByLabel("Console command").press("Enter");
    await expect(page.getByText(/refused: "delete" changes the cluster/)).toBeVisible();
  });

  test("the cluster page falls back to preview data when the API is down", async ({ page }) => {
    await page.route("**/api/v1/clusters**", (r) => r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, json: { detail: "down" } }));
    await signedIn(page, "admin");
    await page.goto("/cluster");
    await expect(page.getByText(/Preview: the cluster API can't be reached/)).toBeVisible();
  });

  test("the command palette navigates, and the theme is remembered", async ({ page }) => {
    await signedIn(page, "viewer");
    await expect(h1(page)).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.getByPlaceholder("Search pages, incidents and actions").fill("inc-006");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/incidents\/inc-006/);
    const toggle = page.getByRole("button", { name: /Switch to (dark|light) theme/ });
    const was = await toggle.getAttribute("aria-label");
    await toggle.click();
    await page.reload();
    await expect(toggle).not.toHaveAttribute("aria-label", was!);
  });
});
