import { expect, test } from "@playwright/test";
import { API, signIn, signedIn } from "./helpers";

test.describe.configure({ mode: "serial" });

let newbiePassword = "";

test("single sign-on says when it isn't set up", async ({ page, request }) => {
  expect((await (await request.get(`${API}/api/v1/auth/sso/config`)).json()).enabled).toBe(false);
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Continue with single sign-on" })).toBeDisabled();
  await expect(page.getByText(/Single sign-on isn't set up for this workspace/)).toBeVisible();
});

test("an SSO error from the provider is shown on the sign-in page", async ({ page }) => {
  await page.goto("/login#sso_error=Your%20email%20domain%20isn%27t%20allowed");
  await expect(page.getByRole("alert")).toContainText("Your email domain isn't allowed");
  await expect(page).not.toHaveURL(/sso_error/);
});

test("an admin adds a user, who can then sign in", async ({ page, browser }) => {
  await signedIn(page, "admin");
  await page.getByRole("link", { name: "Users" }).click();
  await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
  await page.getByRole("button", { name: "Add user" }).click();
  await page.getByLabel("Username").fill("e2e-newbie");
  await page.getByLabel("Display name").fill("Newbie Tester");
  await page.getByRole("dialog").getByRole("button", { name: "Add user" }).click();
  const password = (await page.getByTestId("one-time-password").textContent())!.trim();
  expect(password.length).toBeGreaterThanOrEqual(12);
  newbiePassword = password;
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("cell", { name: /Newbie Tester/ })).toBeVisible();

  const other = await browser.newPage();
  await signIn(other, "e2e-newbie", password);
  await expect(other).not.toHaveURL(/\/login/);
  await other.close();
});

test("deactivating a user signs them out", async ({ page, browser }) => {
  const victim = await browser.newPage();
  await signIn(victim, "e2e-newbie", newbiePassword);
  await expect(victim).not.toHaveURL(/\/login/);

  await signedIn(page, "admin");
  await page.goto("/users");
  await page.getByRole("button", { name: "Edit e2e-newbie" }).click();
  await page.getByRole("button", { name: "Deactivate" }).click();
  await expect(page.getByRole("row", { name: /Newbie Tester/ }).getByText("Deactivated")).toBeVisible();
  // Their open session ends at once: the next request is refused and the app returns to sign-in
  await victim.reload();
  await expect(victim).toHaveURL(/\/login/);
  await victim.close();
});

test("only admins see the Users page", async ({ page }) => {
  await signedIn(page, "approver");
  await page.getByRole("link", { name: /Users/ }).click();
  await expect(page.getByRole("heading", { name: "Users are managed by admins" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add user" })).toHaveCount(0);
});

test("changing your own password keeps you signed in here", async ({ page, request }) => {
  await signedIn(page, "viewer");
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByLabel("Current password").fill("wrong-password");
  const fresh = page.locator('input[autocomplete="new-password"]');
  await fresh.nth(0).fill("a-new-viewer-password");
  await fresh.nth(1).fill("a-new-viewer-password");
  await page.getByRole("dialog").getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("dialog")).toContainText("Current password is wrong");
  await page.getByLabel("Current password").fill("demo-password");
  await page.getByRole("dialog").getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await expect(page).not.toHaveURL(/\/login/);
  const ok = await request.post(`${API}/api/v1/auth/login`, { data: { username: "viewer", password: "a-new-viewer-password" } });
  expect(ok.ok()).toBeTruthy();
});
