/**
 * How GVY would show its status bar: a setting decides what a click does, the
 * tooltip has the most common actions, and the menu has all of them.
 */
import * as vscode from "vscode";
import {
  createStatusItem,
  type Status,
  type StatusAction,
  type StatusItem,
} from "../src/status/index.ts";

const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration("groovy");

const clickCommands: Readonly<Record<string, string>> = {
  logs: "groovy.openLogs",
  restart: "groovy.restartServer",
};

function isVisible(editor: vscode.TextEditor | undefined): boolean {
  switch (settings().get<string>("statusBar.show", "onGroovyFile")) {
    case "always":
      return true;
    case "never":
      return false;
    default:
      return (
        editor !== undefined && vscode.languages.match({ language: "groovy" }, editor.document) > 0
      );
  }
}

/** `kind` is asked every time, because the actions depend on it. */
export function createGroovyStatus(kind: () => Status["kind"]): StatusItem {
  return createStatusItem({
    id: "groovy.serverStatus",
    name: "Groovy",
    priority: 100,
    visible: isVisible,
    click: () => clickCommands[settings().get("statusBar.clickAction", "menu")],
    actions: () => [...problems(kind()), ...serverActions(kind()), ...otherActions()],
  });
}

function problems(kind: Status["kind"]): StatusAction[] {
  const command = "workbench.action.problems.focus";
  return kind === "warning"
    ? [{ icon: "warning", label: "View Problems", command, menuOnly: true }]
    : [];
}

function serverActions(kind: Status["kind"]): StatusAction[] {
  const group = "Server";
  const restart = { command: "groovy.restartServer", group };
  return [
    { icon: "terminal", label: "Open Logs", command: "groovy.openLogs", group },
    { icon: "refresh", label: "Reload Workspace", command: "groovy.gradle.refresh", group },
    ...(kind === "stopped"
      ? [{ icon: "play", label: "Start Server", ...restart }]
      : [
          { icon: "debug-restart", label: "Restart Server", ...restart },
          { icon: "stop-circle", label: "Stop Server", command: "groovy.stopServer", group },
        ]),
  ];
}

function otherActions(): StatusAction[] {
  return [
    {
      icon: "cloud-download",
      label: "Check for Updates",
      command: "groovy.checkForUpdates",
      group: "Version",
      menuOnly: true,
    },
    {
      icon: "settings-gear",
      label: "Log Level",
      description: settings().get("server.logLevel", "info"),
      command: "groovy.setLogLevel",
      group: "Logging",
      menuOnly: true,
    },
    {
      icon: "gear",
      label: "Open Settings",
      command: "workbench.action.openSettings",
      arguments: ["@ext:albertocavalcante.gvy"],
      group: "Help",
      menuOnly: true,
    },
  ];
}
