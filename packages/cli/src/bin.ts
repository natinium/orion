import { basename } from "node:path";
import { EXIT_CODES } from "@orionstack/core";
import { createProcessIo, formatOrionError } from "./io";
import { runCli } from "./index";
import { isNodeVersionAtLeast, ORION_NODE_FLOOR } from "./version";

/**
 * Executable entrypoint for both the `orion` and `create-orion` binaries.
 * Thin on purpose: engine check → agent-aware dispatch → exit code. All
 * real work (and all heavy imports) happens lazily inside `runCli`.
 */

const io = createProcessIo();
const argv = process.argv.slice(2);

if (!isNodeVersionAtLeast(process.versions.node, ORION_NODE_FLOOR)) {
  io.stderr(
    `✗ Orion requires Node.js >= ${ORION_NODE_FLOOR.join(".")} — found ${process.versions.node}.\n` +
      "  Upgrade Node.js (https://nodejs.org), then retry.\n",
  );
  process.exit(EXIT_CODES.RUNTIME_ERROR);
}

const envBinName = process.env["ORION_BIN_NAME"];
const binName =
  envBinName !== undefined && envBinName.trim() !== ""
    ? envBinName.trim()
    : basename(process.argv[1] ?? "");

// Task 11D STEP 5: stdout to a PIPE drains asynchronously — on Windows the
// agent harness saw `orion dev start --open --json` print ZERO bytes because
// the process exited before the write completed. Await an explicit drain
// barrier before setting the exit code so every byte reaches the pipe.
runCli(argv, { binName, io })
  .then(async (code) => {
    await new Promise<void>((resolve) => {
      if (process.stdout.write("") === true) {
        resolve();
        return;
      }
      process.stdout.once("drain", () => resolve());
      // Hard safety: never hang the CLI on a stuck pipe.
      setTimeout(resolve, 500).unref();
    });
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    io.stderr(formatOrionError(error));
    process.exitCode = EXIT_CODES.RUNTIME_ERROR;
  });
