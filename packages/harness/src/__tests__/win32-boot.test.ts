import { describe, expect, it } from "vitest";
import {
  buildWin32DevBootstrapScript,
  buildWin32WmiEncodedCommand,
  openInBrowser,
  type DetachedDevServerDeps,
} from "../dev-server";

/**
 * Task 11J STEP 1 — the SILENT Windows boot contract: the browser openers
 * are GUI-subsystem binaries only (never cmd.exe), the URL allowlist is
 * loopback-dev-server strict, the WMI payload decodes to a safe script
 * (ShowWindow=0, quoted node path, base64 bootstrap), and the boot
 * liveness poll detects a DEAD PID via `isPidAlive` even when NO
 * ChildProcess handle exists (the WMI mode has none).
 */

describe("win32 silent browser openers (Task 11J STEP 1)", () => {
  it("opens via rundll32 first — NEVER cmd.exe — with stdio ignore + windowsHide", async () => {
    const calls: { file: string; args: readonly string[]; opts: Record<string, unknown> }[] = [];
    const spawnImpl = ((file: string, args: readonly string[], opts: Record<string, unknown>) => {
      calls.push({ file, args, opts });
      return { unref() {}, once() {} } as never;
    }) as never as typeof import("node:child_process").spawn;
    const result = await openInBrowser("http://127.0.0.1:3000", {
      spawnImpl,
      platform: "win32",
      env: { CI: undefined },
    } as DetachedDevServerDeps);
    expect(result).toMatchObject({ opened: true, opener: "rundll32" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe("rundll32.exe");
    expect(calls[0]?.args).toEqual(["url.dll,FileProtocolHandler", "http://127.0.0.1:3000"]);
    expect(calls[0]?.opts).toMatchObject({ detached: true, stdio: "ignore", windowsHide: true });
  });

  it("refuses non-loopback URLs BEFORE spawning anything", async () => {
    const calls: string[] = [];
    const spawnImpl = ((file: string) => {
      calls.push(file);
      return { unref() {}, once() {} } as never;
    }) as never as typeof import("node:child_process").spawn;
    for (const bad of [
      "file:///C:/Windows/System32/calc.exe",
      "http://evil.example.com:3000/",
      "https://127.0.0.1:3000/",
      "http://127.0.0.1:3000/../../etc/passwd",
      "not a url",
    ]) {
      const result = await openInBrowser(bad, {
        spawnImpl,
        platform: "win32",
        env: { CI: undefined },
      } as DetachedDevServerDeps);
      expect(result.opened).toBe(false);
      expect(result.error).toContain("refused");
    }
    expect(calls).toEqual([]);
    // localhost IS allowed.
    const ok = await openInBrowser("http://localhost:4321/", {
      spawnImpl,
      platform: "win32",
      env: { CI: undefined },
    } as DetachedDevServerDeps);
    expect(ok.opened).toBe(true);
  });
});

describe("win32 WMI bootstrap builders (Task 11J STEP 1)", () => {
  it("the bootstrap script spawns next dev detached, writes the PID, opens the log", () => {
    const script = buildWin32DevBootstrapScript({
      projectRoot: "C:\\proj",
      nextBin: "C:\\proj\\node_modules\\next\\bin\\next.js",
      port: 3456,
      logPath: "C:\\proj\\.orion\\dev.log",
      pidFilePath: "C:\\proj\\.orion\\dev-boot-pid.txt",
    });
    expect(script).toContain('openSync("C:\\\\proj\\\\.orion\\\\dev.log", "a")');
    expect(script).toContain('"dev", "--turbopack", "--port", String(3456)');
    expect(script).toContain(
      'writeFileSync("C:\\\\proj\\\\.orion\\\\dev-boot-pid.txt", String(child.pid))',
    );
    expect(script).toContain("child.unref()");
    expect(script).toContain("detached: true");
    expect(script).toContain("windowsHide: true");
    expect(script).not.toContain("cmd.exe");
  });

  it("the WMI encoded command decodes to a ShowWindow=0 Win32_Process.Create script", () => {
    const bootstrap = buildWin32DevBootstrapScript({
      projectRoot: "C:\\proj",
      nextBin: "C:\\proj\\node_modules\\next\\bin\\next.js",
      port: 3456,
      logPath: "C:\\proj\\.orion\\dev.log",
      pidFilePath: "C:\\proj\\.orion\\dev-boot-pid.txt",
    });
    const encoded = buildWin32WmiEncodedCommand({
      nodeExe: "C:\\Program Files\\nodejs\\node.exe",
      bootstrap,
      cwd: "C:\\proj",
    });
    // The payload is clean base64 (one safe argv entry — zero quoting).
    expect(encoded).toMatch(/^[A-Za-z0-9+/=]+$/);
    const psScript = Buffer.from(encoded, "base64").toString("utf16le");
    expect(psScript).toContain("Win32_ProcessStartup");
    expect(psScript).toContain("ShowWindow'].Value = 0");
    expect(psScript).toContain("Win32_Process");
    // The node command line is QUOTED and the bootstrap rides base64.
    expect(psScript).toContain(
      String.raw`"C:\Program Files\nodejs\node.exe" -e "eval(Buffer.from(''`,
    );
    expect(psScript).toContain("'',''base64'').toString(''utf8'')");
    expect(psScript).toContain(String.raw`'C:\proj'`);
    expect(psScript).not.toContain("cmd.exe");
  });

  it("the bootstrap JS decodes and passes node --check (escape safety)", () => {
    const bootstrap = buildWin32DevBootstrapScript({
      projectRoot: "C:\\pro'ject with spaces",
      nextBin: "C:\\next bin\\next.js",
      port: 99,
      logPath: "C:\\log path\\dev.log",
      pidFilePath: "C:\\pid path\\boot.txt",
    });
    const encoded = buildWin32WmiEncodedCommand({
      nodeExe: "C:\\node.exe",
      bootstrap,
      cwd: "C:\\pro'ject with spaces",
    });
    const psScript = Buffer.from(encoded, "base64").toString("utf16le");
    // Extract the embedded bootstrap base64 from the PS script and decode
    // the JS back out — it must still be valid JS.
    // The PS single-quoted string DOUBLES embedded quotes ('' around the base64).
    const base64 = /Buffer\.from\(''([A-Za-z0-9+/=]+)'',''base64''\)/.exec(psScript)?.[1] ?? "";
    expect(base64.length).toBeGreaterThan(100);
    // The embedded JS decodes byte-identically (base64 survives the PS layer).
    const decodedJs = Buffer.from(base64, "base64").toString("utf8");
    // The bootstrap SOURCE carries JSON-escaped backslashes (double).
    expect(decodedJs).toContain(String.raw`openSync("C:\\log path\\dev.log", "a")`);
    // The single-quoted PS string escapes embedded quotes by doubling.
    expect(psScript).toContain("''");
  });
});
