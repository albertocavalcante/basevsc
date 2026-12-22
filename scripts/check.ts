/** Runs every check at once and fails if any of them does. */
import { spawn } from "node:child_process";

const checks: Readonly<Record<string, readonly string[]>> = {
  format: ["prettier", "--check", "."],
  // Naming the config makes a missing one an error, and ignores nested ones.
  lint: ["oxlint", "--config", "oxlint.config.ts"],
  types: ["tsc"],
  build: ["tsc", "-p", "tsconfig.build.json"],
  tests: ["vitest", "run"],
};

async function run(name: string, command: readonly string[]): Promise<boolean> {
  const child = spawn("pnpm", ["exec", ...command], {
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32", // pnpm is a script there.
  });
  let output = "";
  const collect = (chunk: Buffer): void => {
    output += chunk.toString();
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const code = await new Promise<number | null>((resolve) => {
    child.once("close", resolve);
  });
  console.log(`${code === 0 ? "ok  " : "FAIL"} ${name}`);
  if (code !== 0 || name === "tests") {
    console.log(output);
  }
  return code === 0;
}

const results = await Promise.all(Object.entries(checks).map(([name, c]) => run(name, c)));
process.exitCode = results.every(Boolean) ? 0 : 1;
