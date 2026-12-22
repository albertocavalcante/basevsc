/**
 * How GVY would use the library: a JVM whose arguments follow the settings,
 * middleware tied to one connection, and work after every start. The declared
 * functions stand for code GVY already has.
 */
import type { Readable } from "node:stream";
import * as vscode from "vscode";
import {
  createLanguageServer,
  type LanguageServer,
  type Log,
  MAX_START_TIMEOUT_SECONDS,
  type ServerSession,
} from "../src/server/index.ts";

declare function resolveJar(signal: AbortSignal): Promise<string>;
declare function findJava(signal: AbortSignal): Promise<{ path: string; version: number }>;
declare function buildJavaArgs(jar: string, javaVersion: number, vmArgs: string[]): string[];
declare function serverEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
declare function pipeServerStderr(input: Readable, log: Log): void;
declare function buildServerSettingsMap(): Record<string, unknown>;
declare function showStatus(session: ServerSession, status: unknown): void;
declare function refreshTests(session: ServerSession): Promise<void>;

const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration("groovy");

export function createGroovyServer(
  context: vscode.ExtensionContext,
  log: vscode.LogOutputChannel,
  files: vscode.FileSystemWatcher
): LanguageServer {
  const server = createLanguageServer({
    id: "groovy",
    name: "Groovy Language Server",
    context,
    log,
    startTimeoutSeconds: () => {
      const seconds = settings().get<number>("server.startTimeoutSeconds", 60);
      return seconds === 0 ? MAX_START_TIMEOUT_SECONDS : seconds; // 0 used to mean "no limit".
    },
    // Runs again after a crash, so changed JVM arguments apply without extra code.
    launch: async (signal) => {
      const [jar, java] = await Promise.all([resolveJar(signal), findJava(signal)]);
      return {
        command: java.path,
        args: buildJavaArgs(jar, java.version, settings().get("server.vmargs", [])),
        env: serverEnvironment(process.env),
      };
    },
    stderr: pipeServerStderr,
    client: (session) => ({
      documentSelector: [{ scheme: "file", language: "groovy" }],
      synchronize: { fileEvents: files },
      initializationOptions: buildServerSettingsMap(),
      features: [
        {
          fillClientCapabilities: (capabilities) => {
            capabilities.experimental = { groovyDocumentAnalysis: true };
          },
          initialize: () => undefined,
          getState: () => ({ kind: "static" }),
          clear: () => undefined,
        },
      ],
      middleware: {
        provideDocumentSymbols: async (document, token, next) => {
          const symbols = await next(document, token);
          return session.signal.aborted ? null : symbols; // Its server is gone.
        },
      },
    }),
  });

  context.subscriptions.push(
    server.onWillStart((session) =>
      session.onNotification("groovy/status", (status: unknown) => {
        showStatus(session, status);
      })
    ),
    server.onDidStart(refreshTests)
  );
  return server;
}
