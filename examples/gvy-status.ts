/**
 * How GVY would show its status bar: a setting decides what a click does, the
 * tooltip has the most common actions, and the menu has all of them. Unlike
 * today, a stopped server offers only "Start", and separators have headings.
 */
import * as vscode from "vscode";
import {
  createStatusItem,
  type Status,
  type StatusAction,
  type StatusItem,
} from "../src/status/index.ts";

const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration("groovy");

const groovyFiles = [{ language: "groovy" }, { language: "jenkinsfile" }];

function clickCommand(): string | undefined {
  switch (settings().get<string>("statusBar.clickAction", "menu")) {
    case "logs":
      return "groovy.openLogs";
    case "restart":
      return "groovy.restartServer";
    default:
      return undefined; // The menu.
  }
}

function isVisible(editor: vscode.TextEditor | undefined): boolean {
  switch (settings().get<string>("statusBar.show", "onGroovyFile")) {
    case "always":
      return true;
    case "never":
      return false;
    default:
      return editor !== undefined && vscode.languages.match(groovyFiles, editor.document) > 0;
  }
}

/** `kind` is asked every time, because the actions depend on it. */
export function createGroovyStatus(kind: () => Status["kind"]): StatusItem {
  return createStatusItem({
    id: "groovy.serverStatus",
    name: "Groovy",
    priority: 100,
    visible: isVisible,
    click: clickCommand,
    actions: () => [...problems(kind()), ...serverActions(kind()), ...menuActions()],
  });
}

function problems(kind: Status["kind"]): StatusAction[] {
  return kind === "warning"
    ? [
        {
          icon: "warning",
          label: "View Problems",
          description: "Show workspace problems",
          command: "workbench.action.problems.focus",
          menuOnly: true,
        },
      ]
    : [];
}

function serverActions(kind: Status["kind"]): StatusAction[] {
  const group = "Server";
  const start = {
    icon: "play",
    label: "Start Server",
    description: "Start the language server",
    command: "groovy.restartServer",
    group,
  };
  const restart = {
    icon: "debug-restart",
    label: "Restart Server",
    description: "Restart the language server",
    command: "groovy.restartServer",
    group,
  };
  const stop = {
    icon: "stop-circle",
    label: "Stop Server",
    description: "Stop the language server",
    command: "groovy.stopServer",
    group,
  };
  return [
    {
      icon: "terminal",
      label: "Open Logs",
      description: "View server output",
      command: "groovy.openLogs",
      group,
    },
    {
      icon: "refresh",
      label: "Reload Workspace",
      description: "Refresh project structure",
      command: "groovy.gradle.refresh",
      group,
    },
    ...(kind === "stopped" ? [start] : [restart, stop]),
  ];
}

function menuActions(): StatusAction[] {
  const level = settings().get<string>("server.logLevel", "info");
  const isDebug = level === "debug" || level === "trace";
  return [
    {
      icon: "info",
      label: "Show Version",
      description: "Show server version info",
      command: "groovy.showVersion",
      group: "Version",
      menuOnly: true,
    },
    {
      icon: "cloud-download",
      label: "Check for Updates",
      description: "Check for server updates",
      command: "groovy.checkForUpdates",
      group: "Version",
      menuOnly: true,
    },
    {
      icon: "bug",
      label: isDebug ? "Disable Debug Logging" : "Enable Debug Logging",
      description: isDebug ? "Return to normal logging" : "Quick toggle for troubleshooting",
      command: "groovy.toggleDebugLogs",
      group: "Logging",
      menuOnly: true,
    },
    {
      icon: "settings-gear",
      label: `Log Level: ${level}`,
      description: "Change server log verbosity",
      command: "groovy.setLogLevel",
      group: "Logging",
      menuOnly: true,
    },
    {
      icon: "gear",
      label: "Open Settings",
      description: "Configure Groovy extension",
      command: "workbench.action.openSettings",
      arguments: ["@ext:albertocavalcante.gvy"],
      group: "Help",
      menuOnly: true,
    },
    {
      icon: "github",
      label: "Report Issue",
      description: "Report a bug or request a feature",
      command: "groovy.reportIssue",
      group: "Help",
      menuOnly: true,
    },
  ];
}
