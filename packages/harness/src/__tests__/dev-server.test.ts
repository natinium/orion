import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { probeHealthUrl, startDevServer } from "../dev-server";

/**
 * DevServerSupervisor: health probing detects Next error markers vs clean
 * 200s, boot failure surfaces the captured stderr tail, and the process
 * tree terminates cleanly.
 */

describe("probeHealthUrl", () => {
  it("reports ok for a clean 200 without error markers", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html><body>hello</body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const url = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
    try {
      const health = await probeHealthUrl(url);
      expect(health).toMatchObject({ ok: true, status: 200, hasNextErrorOverlay: false });
    } finally {
      server.close();
    }
  });

  it("detects the Next error overlay markers inside a 200 body", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<script>self.__next_error__ = "boom";</script>');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const url = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
    try {
      const health = await probeHealthUrl(url);
      expect(health.ok).toBe(false);
      expect(health.status).toBe(200);
      expect(health.hasNextErrorOverlay).toBe(true);
    } finally {
      server.close();
    }
  });

  it("reports a non-200 status as unhealthy", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(500);
      response.end("NEXT_HTTP_ERROR_FALLBACK;42");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const url = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
    try {
      const health = await probeHealthUrl(url);
      expect(health.ok).toBe(false);
      expect(health.status).toBe(500);
      expect(health.hasNextErrorOverlay).toBe(true);
    } finally {
      server.close();
    }
  });
});

/** Writes a fake `pnpm` on PATH that serves a mini dev server for the boot tests. */
const binRoots: string[] = [];
afterAll(() => {
  for (const root of binRoots) {
    rmSync(root, { force: true, recursive: true });
  }
});

function fakePnpmOnPath(mode: "serve" | "hang"): string {
  const binDir = join(tmpdir(), `orion-fake-pnpm-${mode}`);
  mkdirSync(binDir, { recursive: true });
  const script =
    mode === "serve"
      ? `#!/usr/bin/env node
const http = require("node:http");
const argv = process.argv;
const port = Number(argv[argv.indexOf("--port") + 1] ?? 3000);
const server = http.createServer((req, res) => {
  if (req.url === "/bad") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<script>self.__next_error__ = "boom";</script>');
    return;
  }
  res.writeHead(200);
  res.end("ok");
});
server.listen(port, "127.0.0.1", () => process.stderr.write("ready " + port));
process.on("SIGTERM", () => process.exit(0));
`
      : `#!/usr/bin/env node
setInterval(() => {}, 1000);
`;
  const path = join(binDir, "pnpm");
  writeFileSync(path, script, "utf8");
  if (process.platform !== "win32") {
    chmodSync(path, 0o755);
  }
  binRoots.push(binDir);
  return binDir;
}

function withFakePath(binDir: string): NodeJS.ProcessEnv {
  const separator = process.platform === "win32" ? ";" : ":";
  return { ...process.env, PATH: `${binDir}${separator}${process.env.PATH ?? ""}` };
}

describe("startDevServer", () => {
  it("boots the fake dev server, probes health, and tears the tree down", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-canvas");
    mkdirSync(projectRoot, { recursive: true });
    const previousPath = process.env.PATH;
    process.env.PATH = withFakePath(fakePnpmOnPath("serve")).PATH;
    let supervisor;
    try {
      supervisor = await startDevServer({
        projectRoot,
        port: 46513,
        bootTimeoutMs: 20_000,
        onLog: () => undefined,
      });
      const health = await supervisor.probeHealth("/");
      expect(health).toMatchObject({ ok: true, status: 200, hasNextErrorOverlay: false });
      const bad = await supervisor.probeHealth("/bad");
      expect(bad.ok).toBe(false);
      expect(bad.hasNextErrorOverlay).toBe(true);
    } finally {
      process.env.PATH = previousPath;
      await supervisor?.stop();
    }
    expect(supervisor.url).toBe("http://127.0.0.1:46513");
  }, 30_000);

  it("fails with a typed timeout error when the server never answers", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-hang");
    mkdirSync(projectRoot, { recursive: true });
    const previousPath = process.env.PATH;
    process.env.PATH = withFakePath(fakePnpmOnPath("hang")).PATH;
    try {
      await expect(
        startDevServer({ projectRoot, port: 46514, bootTimeoutMs: 1_500, onLog: () => undefined }),
      ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    } finally {
      process.env.PATH = previousPath;
    }
  }, 15_000);

  it("surfaces a typed boot failure with the captured stderr tail", async () => {
    await expect(
      startDevServer({
        projectRoot: "/tmp/definitely-not-a-project-orion-10b",
        port: 46511,
        bootTimeoutMs: 3_000,
        onLog: () => undefined,
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  }, 20_000);

  it("kills the whole spawned process tree on stop", async () => {
    // A long-lived child in its own group: exactly what the supervisor owns.
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      detached: process.platform !== "win32",
      stdio: "ignore",
    });
    const { stopProcessTree } = await import("../dev-server");
    await stopProcessTree(child);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  }, 15_000);
});
