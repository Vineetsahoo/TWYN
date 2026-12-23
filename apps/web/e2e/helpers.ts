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
