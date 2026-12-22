import type { TextEditor } from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStatusItem, type Status, type StatusItemOptions } from "../src/status/index.ts";

/** What the user sees and does. */
const ui = vi.hoisted(() => {
  const changed = new Set<() => void>();
  const item: {
    text: string;
    shown: boolean;
    disposed: boolean;
    command?: string;
    tooltip?: { value: string; isTrusted: unknown };
    backgroundColor?: { id: string };
    accessibilityInformation?: { label: string };
  } = { text: "", shown: false, disposed: false };
  return {
    changed,
    onChange: (listener: () => void) => {
      changed.add(listener);
      return {
        dispose: () => {
          changed.delete(listener);
        },
      };
    },
    item,
    editor: undefined as TextEditor | undefined,
    commands: new Map<string, () => unknown>(),
    menu: { placeHolder: "", labels: [] as string[], pick: undefined as string | undefined },
  };
});

vi.mock("vscode", () => {
  return {
    StatusBarAlignment: { Left: 1 },
    ThemeColor: class {
      readonly id: string;
      constructor(id: string) {
        this.id = id;
      }
    },
    MarkdownString: class {
      value: string;
      constructor(value: string) {
        this.value = value;
      }
      appendMarkdown(text: string): this {
        this.value += text;
        return this;
      }
      appendText(text: string): this {
        this.value += text.replaceAll(/[\\`*_{}[\]()#+\-!~$]/gu, String.raw`\$&`);
        return this;
      }
    },
    commands: {
      registerCommand: (id: string, run: () => unknown) => {
        ui.commands.set(id, run);
        return { dispose: () => ui.commands.delete(id) };
      },
      executeCommand: (id: string) => ui.commands.get(id)?.(),
    },
    window: {
      get activeTextEditor() {
        return ui.editor;
      },
      createStatusBarItem: () =>
        Object.assign(ui.item, {
          show: () => (ui.item.shown = true),
          hide: () => (ui.item.shown = false),
          dispose: () => (ui.item.disposed = true),
        }),
      onDidChangeActiveTextEditor: ui.onChange,
      showQuickPick: (items: { label: string }[], options: { placeHolder: string }) => {
        ui.menu.placeHolder = options.placeHolder;
        ui.menu.labels = items.map((item) => item.label);
        return Promise.resolve(items.find((item) => item.label === ui.menu.pick));
      },
    },
    workspace: { onDidChangeConfiguration: ui.onChange },
  };
});

const openLogs = { icon: "output", label: "Open Logs", command: "groovy.openLogs" };
const restart = { icon: "debug-restart", label: "Restart", command: "groovy.restart" };

const create = (options: Partial<StatusItemOptions> = {}): ReturnType<typeof createStatusItem> =>
  createStatusItem({
    id: "groovy.status",
    name: "Groovy",
    actions: () => [openLogs, restart],
    ...options,
  });

function notifyChange(): void {
  for (const listener of ui.changed) {
    listener();
  }
}

describe("createStatusItem", () => {
  beforeEach(() => {
    ui.commands.clear();
    ui.changed.clear();
    ui.editor = undefined;
    ui.menu.pick = undefined;
  });

  it.for<[Status, string, string | undefined, string]>([
    [{ kind: "ready" }, "$(pass-filled) Groovy", undefined, "Groovy: Ready"],
    [
      { kind: "busy", text: "Indexing", detail: "23 of\n456 files" },
      "$(loading~spin) Groovy: Indexing",
      undefined,
      "Groovy: Indexing. 23 of 456 files",
    ],
    [
      { kind: "warning", text: "No JDK" },
      "$(warning) Groovy: No JDK",
      "statusBarItem.warningBackground",
      "Groovy: Warning, No JDK",
    ],
    [{ kind: "error" }, "$(error) Groovy", "statusBarItem.errorBackground", "Groovy: Error"],
    [{ kind: "stopped" }, "$(stop-circle) Groovy", undefined, "Groovy: Stopped"],
    [{ kind: "ready", icon: "eye" }, "$(eye) Groovy", undefined, "Groovy: Ready"],
  ])("shows %o", ([status, text, background, spoken]) => {
    create().set(status);
    expect(ui.item.text).toBe(text);
    expect(ui.item.backgroundColor?.id).toBe(background);
    expect(ui.item.accessibilityInformation?.label).toBe(spoken);
  });

  it("offers the actions in the tooltip, which can run nothing else", () => {
    create().set({ kind: "error", detail: "[click](command:evil)" });
    expect(ui.item.tooltip?.value).toBe(
      [
        "**Groovy**",
        "$(error) Error",
        String.raw`\[click\]\(command:evil\)`,
        "---",
        "[$(output) Open Logs](command:groovy.openLogs) · [$(debug-restart) Restart](command:groovy.restart)",
      ].join("\n\n")
    );
    expect(ui.item.tooltip?.isTrusted).toEqual({
      enabledCommands: ["groovy.openLogs", "groovy.restart"],
    });
  });

  it("runs the action picked from the menu", async () => {
    const run = vi.fn<() => void>();
    ui.commands.set("groovy.restart", run);
    create().set({ kind: "ready" });
    ui.menu.pick = "$(debug-restart) Restart";
    await ui.commands.get(ui.item.command ?? "")?.();
    expect(ui.menu.placeHolder).toBe("Groovy: Ready");
    expect(ui.menu.labels).toEqual(["$(output) Open Logs", "$(debug-restart) Restart"]);
    expect(run).toHaveBeenCalledOnce();
  });

  it("offers what is possible at that moment", async () => {
    let actions = [openLogs];
    const status = create({ actions: () => actions });
    actions = [restart];
    await ui.commands.get("groovy.status.menu")?.();
    expect(ui.menu.labels).toEqual(["$(debug-restart) Restart"]);
    status.set({ kind: "ready" });
    expect(ui.item.tooltip?.value).not.toContain("Open Logs");
  });

  it("is visible only where it is wanted", () => {
    create({ visible: (editor) => editor?.document.languageId === "groovy" });
    expect(ui.item.shown).toBe(false);
    ui.editor = { document: { languageId: "groovy" } } as TextEditor;
    notifyChange();
    expect(ui.item.shown).toBe(true);
    ui.editor = undefined;
    notifyChange();
    expect(ui.item.shown).toBe(false);
  });

  it("leaves nothing behind", () => {
    create().dispose();
    expect(ui.item.disposed).toBe(true);
    expect(ui.commands.size + ui.changed.size).toBe(0);
  });
});
