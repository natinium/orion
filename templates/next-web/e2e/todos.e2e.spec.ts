import { AxeBuilder } from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

/**
 * Orion template E2E (production server on :3211, isolated libSQL file).
 *
 * 1. Proxy/header-bypass probes — protected surfaces never leak.
 * 2. Real authenticated CRUD with SSR hydration + persistence.
 * 3. WCAG 2.1 AA accessibility audits (@axe-core/playwright).
 * 4. Scalar + MCP discovery smoke checks.
 */

const BYPASS_HEADERS = {
  "x-middleware-subrequest": "src/proxy:src/proxy:src/proxy",
  "x-middleware-rewrite": "/todos",
  "x-nextjs-data": "1",
};

/**
 * Marker todo created before the probes run: if any unauthenticated path
 * leaks the authenticated user's data, this title appears in the body and
 * the probe fails. Absence of the DTO marker `updatedAt` doubles as a
 * structural check against dehydrated-query flight payloads.
 */
const LEAK_MARKER_TITLE = "e2e-leak-marker-do-not-serve";

async function probeDenied(page: Page, path: string): Promise<void> {
  const response = await page.request.get(path, { headers: BYPASS_HEADERS });
  // With cacheComponents the PPR shell may answer 200; the auth-gated hole
  // streams a login redirect — either way NO protected data may appear.
  expect([200, 307, 308, 401, 403, 404]).toContain(response.status());
  const body = await response.text();
  expect(body).not.toContain(LEAK_MARKER_TITLE);
  expect(body).not.toContain('"updatedAt"');
}

test.describe("security probes", () => {
  let markerCookie = "";

  test.beforeAll(async ({ request }) => {
    const email = `e2e-probe-${randomUUID()}@orion.dev`;
    const signUp = await request.post("/api/auth/sign-up/email", {
      data: { email, password: "orion-e2e-password-1", name: "Probe User" },
    });
    expect(signUp.status()).toBe(200);
    const sessionCookie = signUp
      .headersArray()
      .find(
        (header) =>
          header.name.toLowerCase() === "set-cookie" &&
          header.value.startsWith("better-auth.session_token="),
      );
    expect(sessionCookie).toBeDefined();
    markerCookie = sessionCookie?.value.split(";")[0] ?? "";
    const created = await request.post("/api/rpc/todos/create", {
      data: { json: { title: LEAK_MARKER_TITLE } },
      headers: { cookie: markerCookie, "content-type": "application/json" },
    });
    expect(created.status()).toBe(200);
  });

  test("header-forged proxy subrequest cannot bypass /todos", async ({ page }) => {
    await probeDenied(page, "/todos");
  });

  test("unauthenticated RPC list is rejected with typed 401", async ({ page }) => {
    const response = await page.request.post("/api/rpc/todos/list", {
      data: { json: {} },
      headers: {
        ...BYPASS_HEADERS,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
    });
    expect(response.status()).toBe(401);
    const body = (await response.json()) as { json?: { code?: string } };
    expect(body.json?.code).toBe("AUTH_UNAUTHORIZED");
  });

  test("duplicate query params and RSC prefetch headers cannot bypass /todos", async ({ page }) => {
    const response = await page.request.get("/todos?bypass=1&bypass=2", {
      headers: {
        ...BYPASS_HEADERS,
        rsc: "1",
        "next-router-prefetch": "1",
        "next-router-state-tree": JSON.stringify(["", { children: ["(dashboard)", {}] }]),
      },
      maxRedirects: 0,
    });
    // PPR shells answer 200; whatever the status, the marker todo must not leak.
    expect([200, 307, 308, 401, 403]).toContain(response.status());
    const body = await response.text();
    expect(body).not.toContain(LEAK_MARKER_TITLE);
    expect(body).not.toContain('"updatedAt"');
  });

  test("MCP endpoint rejects cookie-only requests with discovery pointer", async ({ page }) => {
    const response = await page.request.post("/api/mcp", {
      data: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      headers: { "content-type": "application/json" },
    });
    expect(response.status()).toBe(401);
    const www = response.headers()["www-authenticate"] ?? "";
    expect(www).toContain("/.well-known/mcp.json");
  });
});

test.describe("authenticated CRUD + hydration", () => {
  const uniqueSuffix = () => randomUUID();
  let email = "";

  test.beforeEach(() => {
    email = `e2e-${uniqueSuffix()}@orion.dev`;
  });

  async function signUpViaApi(page: Page): Promise<{ cookieName: string; cookieValue: string }> {
    // Sign-up through the real Better Auth route, then adopt its session
    // cookie. Better Auth may emit several Set-Cookie headers (session_data
    // cache etc.) — filter by NAME, header order is not guaranteed.
    const response = await page.request.post("/api/auth/sign-up/email", {
      data: { email, password: "orion-e2e-password-1", name: "E2E User" },
    });
    expect(response.status()).toBe(200);
    const sessionCookie = response
      .headersArray()
      .find(
        (header) =>
          header.name.toLowerCase() === "set-cookie" &&
          header.value.startsWith("better-auth.session_token="),
      );
    expect(sessionCookie).toBeDefined();
    const pair = sessionCookie?.value.split(";")[0] ?? "";
    const equalsIndex = pair.indexOf("=");
    return {
      cookieName: pair.slice(0, equalsIndex),
      cookieValue: decodeURIComponent(pair.slice(equalsIndex + 1)),
    };
  }

  test("sign-up, create, toggle and reload (SSR hydration + persistence)", async ({ page }) => {
    const { cookieName, cookieValue } = await signUpViaApi(page);
    await page.context().addCookies([
      {
        name: cookieName,
        url: "http://localhost:3211/",
        value: cookieValue,
      },
    ]);

    await page.goto("/todos");
    await expect(page.getByRole("heading", { name: "Todos" })).toBeVisible();

    // Create a todo through the TanStack Form UI.
    const title = `E2E todo ${uniqueSuffix()}`;
    await page.getByLabel("New todo title").fill(title);
    await page.getByRole("button", { name: "Add todo" }).click();
    await expect(page.getByText(title)).toBeVisible();

    // Toggle it complete through the table.
    await page.getByRole("button", { name: `Mark ${title} as done` }).click();
    await expect(page.getByRole("button", { name: `Mark ${title} as open` })).toBeVisible();

    // Reload: the row persists (DB) and hydrates without refetch flicker.
    await page.reload();
    await expect(page.getByText(title)).toBeVisible();
    await expect(page.getByRole("button", { name: `Mark ${title} as open` })).toBeVisible();
  });

  test("sign-up surface works through the UI", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("orion-e2e-password-1");
    await page.getByRole("button", { name: "Sign up" }).click();
    await expect(page).toHaveURL(/\/todos/);
    await expect(page.getByRole("heading", { name: "Todos" })).toBeVisible();
  });
});

test.describe("accessibility (WCAG 2.1 AA)", () => {
  test("landing page has zero critical/serious violations", async ({ page }) => {
    await page.goto("/");
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    const blocking = results.violations.filter(
      (violation) => violation.impact === "critical" || violation.impact === "serious",
    );
    expect(blocking).toEqual([]);
  });

  test("login page has zero critical/serious violations", async ({ page }) => {
    await page.goto("/login");
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    const blocking = results.violations.filter(
      (violation) => violation.impact === "critical" || violation.impact === "serious",
    );
    expect(blocking).toEqual([]);
  });

  test("todos page (unauthenticated shell) has zero critical/serious violations", async ({
    page,
  }) => {
    await page.goto("/todos");
    await page.waitForLoadState("networkidle");
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    const blocking = results.violations.filter(
      (violation) => violation.impact === "critical" || violation.impact === "serious",
    );
    expect(blocking).toEqual([]);
  });
});

test.describe("discovery surfaces", () => {
  test("OpenAPI document is valid JSON containing todos paths", async ({ page }) => {
    const response = await page.request.get("/api/openapi.json");
    expect(response.status()).toBe(200);
    const spec = (await response.json()) as { paths?: Record<string, unknown> };
    expect(Object.keys(spec.paths ?? {}).length).toBeGreaterThan(0);
    const joined = JSON.stringify(spec.paths);
    expect(joined).toContain("todos");
  });

  test("Scalar docs render", async ({ page }) => {
    const response = await page.request.get("/api/docs");
    expect(response.status()).toBe(200);
  });

  test("MCP discovery advertises 2025-11-25 + bearer auth", async ({ page }) => {
    const response = await page.request.get("/.well-known/mcp.json");
    expect(response.status()).toBe(200);
    const doc = (await response.json()) as {
      mcpVersion?: string;
      endpoint?: string;
      tools?: { name: string }[];
    };
    expect(doc.mcpVersion).toBe("2025-11-25");
    expect(doc.endpoint).toBe("/api/mcp");
    expect(doc.tools?.map((tool) => tool.name).sort()).toEqual([
      "create_todo",
      "list_todos",
      "toggle_todo",
    ]);
  });

  test("AI chat streams a deterministic offline mock without a key", async ({ page }) => {
    const cookie = await page.request.post("/api/auth/sign-up/email", {
      data: {
        email: `e2e-ai-${randomUUID()}@orion.dev`,
        password: "orion-e2e-password-1",
        name: "AI",
      },
    });
    expect(cookie.status()).toBe(200);
    const sessionCookie = cookie
      .headersArray()
      .find(
        (header) =>
          header.name.toLowerCase() === "set-cookie" &&
          header.value.startsWith("better-auth.session_token="),
      );
    const sessionToken = sessionCookie?.value.split(";")[0] ?? "";
    const response = await page.request.post("/api/ai/chat", {
      data: {
        messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hello orion" }] }],
      },
      headers: {
        cookie: sessionToken,
        "content-type": "application/json",
      },
    });
    expect(response.status()).toBe(200);
    const text = await response.text();
    expect(text).toContain("[orion offline mode]");
    expect(text).toContain("MetricCard");
  });
});
