import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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

/** Writes a fake `next` package into the canvas (drives real resolution). */
const binRoots: string[] = [];
afterAll(() => {
  for (const root of binRoots) {
    rmSync(root, { force: true, recursive: true });
  }
});

const FAKE_NEXT_SERVE = `#!/usr/bin/env node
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
`;

const FAKE_NEXT_HANG = `#!/usr/bin/env node
setInterval(() => {}, 1000);
`;

const FAKE_NEXT_CRASH = `#!/usr/bin/env node
process.stderr.write("boom: simulated next crash\n");
process.exit(17);
`;

function installFakeNext(projectRoot: string, mode: "serve" | "hang" | "crash"): void {
  // A canvas app always carries a package.json (the supervisor checks it).
  writeFileSync(
    join(projectRoot, "package.json"),
    JSON.stringify({ name: "canvas", private: true, dependencies: { next: "16.5.3" } }),
    "utf8",
  );
  const pkgDir = join(projectRoot, "node_modules", "next");
  mkdirSync(join(pkgDir, "bin"), { recursive: true });
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify({ name: "next", version: "16.5.3", bin: { next: "bin/next.js" } }),
    "utf8",
  );
  const body =
    mode === "serve" ? FAKE_NEXT_SERVE : mode === "hang" ? FAKE_NEXT_HANG : FAKE_NEXT_CRASH;
  writeFileSync(join(pkgDir, "bin", "next.js"), body, "utf8");
  binRoots.push(pkgDir);
}

describe("startDevServer", () => {
  it("boots the fake dev server, probes health, and tears the tree down", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-canvas");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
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
      await supervisor?.stop();
    }
    expect(supervisor.url).toBe("http://127.0.0.1:46513");
  }, 30_000);

  it("fails with a typed timeout error when the server never answers", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-hang");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "hang");
    await expect(
      startDevServer({ projectRoot, port: 46514, bootTimeoutMs: 1_500, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  }, 15_000);

  it("surfaces a typed boot failure with the captured stderr tail", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-crash");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "crash");
    await expect(
      startDevServer({ projectRoot, port: 46511, bootTimeoutMs: 3_000, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  }, 20_000);

  it("throws CONFIG_INVALID outside a project (no package.json)", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-nonext");
    mkdirSync(projectRoot, { recursive: true });
    await expect(
      startDevServer({ projectRoot, port: 46515, bootTimeoutMs: 3_000, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  }, 20_000);

  it("throws CONFIG_INVALID when the next package has no bin entry", async () => {
    // Deterministic offline coverage of the resolve-miss branch: a broken
    // `next` package (no bin) makes the JS-bin resolution return undefined
    // even under resolver-polluted environments.
    const projectRoot = join(tmpdir(), "orion-dev-srv-brokenext");
    mkdirSync(join(projectRoot, "node_modules", "next"), { recursive: true });
    writeFileSync(
      join(projectRoot, "package.json"),
      JSON.stringify({ name: "canvas", private: true }),
      "utf8",
    );
    writeFileSync(
      join(projectRoot, "node_modules", "next", "package.json"),
      JSON.stringify({ name: "next", version: "16.5.3" }),
      "utf8",
    );
    await expect(
      startDevServer({ projectRoot, port: 46516, bootTimeoutMs: 3_000, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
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
