/** How Sky would use the library: one binary, no middleware. */
import * as vscode from "vscode";
import { createLanguageServer, type LanguageServer } from "../src/server/index.ts";

let server: LanguageServer | undefined;

const settings = (): vscode.WorkspaceConfiguration =>
  vscode.workspace.getConfiguration("sky-starlark");

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Sky - Starlark", { log: true });
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  const files = vscode.workspace.createFileSystemWatcher("**/*.{bzl,star,sky}");
  const debug = context.extensionMode === vscode.ExtensionMode.Development;

  const sky = createLanguageServer({
    id: "sky-starlark",
    name: "Sky - Starlark Language Server",
    context,
    log,
    startTimeoutSeconds: () => settings().get("server.startTimeout"),
    launch: () => {
      const path = settings().get<string>("server.path", "");
      // A bare name is looked up on PATH without blocking other extensions.
      return {
        command: path === "" ? "skyls" : path,
        args: debug ? ["-v"] : [],
      };
    },
    client: () => ({
      documentSelector: [
        { scheme: "file", language: "starlark" },
        { scheme: "untitled", language: "starlark" },
      ],
      synchronize: { fileEvents: files },
    }),
  });
  server = sky;

  context.subscriptions.push(
    log,
    status,
    files,
    sky.onDidChangeState((state) => {
      status.text = state.status === "running" ? "$(check) Sky" : `$(circle-slash) Sky`;
      status.tooltip = state.status === "failed" ? state.message : state.status;
      status.show();
    }),
    vscode.commands.registerCommand("sky-starlark.restartServer", () => sky.restart())
  );
  void sky.start(); // Not awaited, so that `deactivate` runs even during a slow start.
}

export function deactivate(): Promise<unknown> | undefined {
  return server?.dispose();
}
