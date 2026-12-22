/** How Sky would use the library: one binary, no middleware. */
import * as vscode from "vscode";
import {
  createLanguageServer,
  type LanguageServer,
  type ServerState,
} from "../src/server/index.ts";
import { createStatusItem, type Status } from "../src/status/index.ts";

let server: LanguageServer | undefined;

const settings = (): vscode.WorkspaceConfiguration =>
  vscode.workspace.getConfiguration("sky-starlark");

function toStatus(state: ServerState): Status {
  switch (state.status) {
    case "running":
      return { kind: "ready" };
    case "starting":
      return { kind: "busy", text: "Starting" };
    case "stopping":
      return { kind: "busy", text: "Stopping" };
    case "stopped":
      return { kind: "stopped" };
    case "failed":
      return { kind: "error", detail: state.message };
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Sky - Starlark", { log: true });
  const status = createStatusItem({
    id: "sky-starlark.status",
    name: "Sky",
    actions: () => [
      { icon: "output", label: "Open Log", command: "sky-starlark.openLog" },
      { icon: "debug-restart", label: "Restart Server", command: "sky-starlark.restartServer" },
    ],
  });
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
      status.set(toStatus(state));
    }),
    vscode.commands.registerCommand("sky-starlark.openLog", () => {
      log.show();
    }),
    vscode.commands.registerCommand("sky-starlark.restartServer", () => sky.restart())
  );
  void sky.start(); // Not awaited, so that `deactivate` runs even during a slow start.
}

export function deactivate(): Promise<unknown> | undefined {
  return server?.dispose();
}
