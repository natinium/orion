import { ORION_VERSION } from "./index";

const args = process.argv.slice(2);

if (args.includes("--version") || args.includes("-v")) {
  console.log(ORION_VERSION);
} else {
  console.log("orion v" + ORION_VERSION);
  console.log("");
  console.log("Orion — deterministic full-stack application platform.");
  console.log("Commands land in v0.1.0. See https://github.com/natinium/orion");
}
