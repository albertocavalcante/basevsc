/**
 * Packs the library into `release/` and tries the tarball the way an extension
 * would: it holds only what was built, every entry loads, and the examples
 * compile against it.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import manifest from "../package.json" with { type: "json" };

const consumer = "release/consumer";
const installed = `${consumer}/node_modules/${manifest.name}`;
const tarball = `release/${manifest.name}-${manifest.version}.tgz`;

const run = (command: string, ...args: readonly string[]): string =>
  execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 60_000,
  });

function pack(): void {
  rmSync("dist", { recursive: true, force: true });
  rmSync("release", { recursive: true, force: true });
  run("pnpm", "build");
  run("pnpm", "pack", "--out", tarball);
}

function checkFiles(): void {
  const built = globSync("src/**/*.ts").flatMap((source) => {
    const output = source.replace(/^src/u, "dist").replace(/\.ts$/u, "");
    return [`${output}.js`, `${output}.d.ts`];
  });
  const packed = run("tar", "-tzf", tarball).trim().split("\n");
  assert.deepEqual(
    packed.map((file) => file.replace("package/", "")).toSorted(),
    [...built, "LICENSE", "README.md", "package.json"].toSorted()
  );
}

/** This repository has more packages installed than an extension would. */
function checkImports(): void {
  const declared = new Set(["vscode", ...Object.keys(manifest.peerDependencies)]);
  for (const file of globSync("dist/**/*.js")) {
    for (const [, imported = ""] of readFileSync(file, "utf8").matchAll(/from "([^."][^"]*)"/gu)) {
      const [dependency = ""] = imported.split("/");
      assert.ok(
        imported.startsWith("node:") || declared.has(dependency),
        `${file} imports ${imported}, which package.json does not declare`
      );
    }
  }
}

/** An extension with the tarball installed. Its other dependencies come from this repository. */
function install(): void {
  mkdirSync(installed, { recursive: true });
  run("tar", "-xzf", tarball, "--strip-components=1", "-C", installed);
  writeFileSync(`${consumer}/package.json`, '{ "type": "module" }');
}

function checkEntries(): void {
  for (const entry of Object.keys(manifest.exports)) {
    // The fake server is a program, so it would keep running.
    const load = `await import("${entry.replace(".", manifest.name)}"); process.exit();`;
    writeFileSync(`${consumer}/load.js`, load);
    run("node", "--import", "./test/setup.ts", `${consumer}/load.js`);
  }
}

function checkTypes(): void {
  for (const example of globSync("*.ts", { cwd: "examples" })) {
    const source = readFileSync(`examples/${example}`, "utf8");
    writeFileSync(
      `${consumer}/${example}`,
      source.replaceAll(/\.\.\/src\/(\w+)\/index\.ts/gu, `${manifest.name}/$1`)
    );
  }
  writeFileSync(
    `${consumer}/tsconfig.json`,
    JSON.stringify({
      extends: "../../tsconfig.json",
      compilerOptions: { rootDir: ".", skipLibCheck: false, allowImportingTsExtensions: false },
      include: ["*.ts"],
    })
  );
  run("pnpm", "exec", "tsc", "-p", consumer);
}

pack();
checkFiles();
checkImports();
install();
checkEntries();
checkTypes();
rmSync(consumer, { recursive: true });
console.log(`ok   ${tarball}`);
