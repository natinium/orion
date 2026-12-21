import { AxeBuilder } from "@axe-core/playwright";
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

async function probeDenied(page: Page, path: string): Promise<void> {
  const response = await page.request.get(path, { headers: BYPASS_HEADERS });
  // 307 (redirect to login) or 4xx — never a 200 with protected content.
  expect([307, 308, 401, 403, 404]).toContain(response.status());
  const body = await response.text();
  expect(body).not.toContain("Ship Orion");
}

test.describe("security probes", () => {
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
    expect([307, 308, 401, 403]).toContain(response.status());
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
  const uniqueSuffix = () => Date.now();
  let email = "";

  test.beforeEach(() => {
    email = `e2e-${uniqueSuffix()}@orion.dev`;
  });

  async function signUpViaApi(page: Page): Promise<string> {
    // Sign-up through the real Better Auth route, then adopt its session cookie.
    const response = await page.request.post("/api/auth/sign-up/email", {
      data: { email, password: "orion-e2e-password-1", name: "E2E User" },
    });
    expect(response.status()).toBe(200);
    const setCookie = response
      .headersArray()
      .find((header) => header.name.toLowerCase() === "set-cookie");
    expect(setCookie).toBeDefined();
    return setCookie?.value ?? "";
  }

  test("sign-up, create, toggle and reload (SSR hydration + persistence)", async ({ page }) => {
    const cookiePair = await signUpViaApi(page);
    const equalsIndex = cookiePair.indexOf("=");
    const cookieName = cookiePair.slice(0, equalsIndex);
    const cookieValue = cookiePair.slice(equalsIndex + 1);
    await page.context().addCookies([
      {
        domain: "localhost",
        name: cookieName,
        path: "/",
        value: decodeURIComponent(cookieValue),
        url: "http://localhost:3211/",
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
        email: `e2e-ai-${Date.now()}@orion.dev`,
        password: "orion-e2e-password-1",
        name: "AI",
      },
    });
    const setCookie = cookie
      .headersArray()
      .find((header) => header.name.toLowerCase() === "set-cookie");
    const sessionCookie = setCookie?.value.split(";")[0] ?? "";
    const response = await page.request.post("/api/ai/chat", {
      data: {
        messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hello orion" }] }],
      },
      headers: {
        cookie: sessionCookie,
        "content-type": "application/json",
      },
    });
    expect(response.status()).toBe(200);
    const text = await response.text();
    expect(text).toContain("[orion offline mode]");
    expect(text).toContain("MetricCard");
  });
});
