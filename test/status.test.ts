import type { TextEditor } from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStatusItem,
  type Status,
  type StatusAction,
  type StatusItemOptions,
} from "../src/status/index.ts";

/** An event that tests fire. */
const createEvent = vi.hoisted(() => () => {
  const listeners = new Set<() => void>();
  return {
    listeners,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    fire: () => {
      for (const listener of listeners) {
        listener();
      }
    },
  };
});

/** An entry of the menu, or a heading if it has a kind. */
interface Row {
  readonly label: string;
  readonly kind?: number;
  readonly description?: string;
}

/** What the user sees and does. */
const ui = vi.hoisted(() => {
  const item: {
    text: string;
    shown: boolean;
    disposed: boolean;
    command?: string;
    priority?: number;
    tooltip?: { value: string; isTrusted: unknown };
    backgroundColor?: { id: string };
    accessibilityInformation?: { label: string };
  } = { text: "", shown: false, disposed: false };
  return {
    editorChanged: createEvent(),
    settingsChanged: createEvent(),
    item,
    editor: undefined as TextEditor | undefined,
    commands: new Map<string, (...values: unknown[]) => unknown>(),
    menu: { placeHolder: "", rows: [] as string[], pick: undefined as string | undefined },
  };
});

vi.mock("vscode", () => {
  return {
    StatusBarAlignment: { Left: 1 },
    QuickPickItemKind: { Separator: -1 },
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
      registerCommand: (id: string, run: (...values: unknown[]) => unknown) => {
        ui.commands.set(id, run);
        return { dispose: () => ui.commands.delete(id) };
      },
      executeCommand: (id: string, ...values: unknown[]) => ui.commands.get(id)?.(...values),
    },
    window: {
      get activeTextEditor() {
        return ui.editor;
      },
      createStatusBarItem: (_id: string, _alignment: number, priority?: number) =>
        Object.assign(ui.item, {
          priority,
          show: () => (ui.item.shown = true),
          hide: () => (ui.item.shown = false),
          dispose: () => (ui.item.disposed = true),
        }),
      onDidChangeActiveTextEditor: ui.editorChanged.subscribe,
      showQuickPick: (items: Row[], options: { placeHolder: string }) => {
        ui.menu.placeHolder = options.placeHolder;
        ui.menu.rows = items.map(({ label, kind, description = "" }) =>
          kind === undefined ? `${label} ${description}`.trim() : `--- ${label}`
        );
        return Promise.resolve(items.find((item) => item.label === ui.menu.pick));
      },
    },
    workspace: { onDidChangeConfiguration: ui.settingsChanged.subscribe },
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

describe("createStatusItem", () => {
  beforeEach(() => {
    ui.commands.clear();
    ui.editorChanged.listeners.clear();
    ui.settingsChanged.listeners.clear();
    Object.assign(ui.item, { text: "", shown: false, disposed: false });
    ui.editor = undefined;
    ui.menu.pick = undefined;
  });

  it.for<[Status, string, string | undefined, string]>([
    [{ kind: "ready" }, "$(pass-filled) Groovy", undefined, "Groovy: Ready"],
    [
      { kind: "busy", text: "Indexing", detail: "23 of\n456 files" },
      "$(loading~spin) Groovy: Indexing",
      undefined,
      "Groovy: Working, Indexing. 23 of 456 files",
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
    [
      { kind: "ready", text: "$(error)" },
      String.raw`$(pass-filled) Groovy: \$(error)`,
      undefined,
      "Groovy: Ready, $(error)",
    ],
  ])("shows %o", ([status, text, background, spoken]) => {
    create().set(status);
    expect(ui.item.text).toBe(text);
    expect(ui.item.backgroundColor?.id).toBe(background);
    expect(ui.item.accessibilityInformation?.label).toBe(spoken);
  });

  it("starts as stopped and visible", () => {
    create();
    expect(ui.item).toMatchObject({ text: "$(stop-circle) Groovy", shown: true });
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
    expect(ui.menu.rows).toEqual(["$(output) Open Logs", "$(debug-restart) Restart"]);
    expect(run).toHaveBeenCalledOnce();
  });

  it("offers what is possible at that moment", async () => {
    let actions = [openLogs];
    const status = create({ actions: () => actions });
    actions = [restart];
    await ui.commands.get("groovy.status.menu")?.();
    expect(ui.menu.rows).toEqual(["$(debug-restart) Restart"]);
    status.set({ kind: "ready" });
    expect(ui.item.tooltip?.value).not.toContain("Open Logs");
  });

  it("keeps some actions, and all arguments, out of the tooltip", async () => {
    const run = vi.fn<(...values: unknown[]) => void>();
    ui.commands.set("settings.open", run);
    const settings = {
      icon: "gear",
      label: "Settings",
      command: "settings.open",
      arguments: ["@ext:groovy", 1],
      menuOnly: true,
    } as const;
    create({ actions: () => [openLogs, settings] });
    expect(ui.item.tooltip?.value).not.toContain("Settings");
    expect(ui.item.tooltip?.isTrusted).toEqual({ enabledCommands: ["groovy.openLogs"] });
    ui.menu.pick = "$(gear) Settings";
    await ui.commands.get("groovy.status.menu")?.();
    expect(run).toHaveBeenCalledExactlyOnceWith("@ext:groovy", 1);
    // @ts-expect-error -- a tooltip link must not carry arguments.
    const wrong: StatusAction = { ...settings, menuOnly: false };
    expect(wrong).toBeDefined();
  });

  it("describes and groups the entries of the menu", async () => {
    const actions = [
      openLogs,
      { ...restart, group: "Server", description: "Takes a while" },
      { ...openLogs, group: "Server" },
      { ...openLogs, group: "Help" },
      openLogs,
    ];
    create({ actions: () => actions });
    await ui.commands.get("groovy.status.menu")?.();
    expect(ui.menu.rows).toEqual([
      "$(output) Open Logs",
      "--- Server",
      "$(debug-restart) Restart Takes a while",
      "$(output) Open Logs",
      "--- Help",
      "$(output) Open Logs",
      "--- ",
      "$(output) Open Logs",
    ]);
  });

  it("runs the command a setting chooses on click, and the menu otherwise", () => {
    let command: string | undefined;
    create({ click: () => command });
    expect(ui.item.command).toBe("groovy.status.menu");
    command = "groovy.openLogs";
    ui.settingsChanged.fire();
    expect(ui.item.command).toBe("groovy.openLogs");
    expect(ui.commands.has("groovy.status.menu")).toBe(true);
    command = undefined;
    ui.settingsChanged.fire();
    expect(ui.item.command).toBe("groovy.status.menu");
  });

  it("takes the position it is given", () => {
    create({ priority: 100 });
    expect(ui.item.priority).toBe(100);
  });

  it("is visible only where it is wanted", () => {
    let wanted = true;
    const status = create({
      visible: (editor) => wanted && editor?.document.languageId === "groovy",
    });
    expect(ui.item.shown).toBe(false);
    ui.editor = { document: { languageId: "groovy" } } as TextEditor;
    ui.editorChanged.fire();
    expect(ui.item.shown).toBe(true);
    wanted = false;
    ui.settingsChanged.fire();
    expect(ui.item.shown).toBe(false);
    wanted = true;
    status.set({ kind: "ready" });
    expect(ui.item.shown).toBe(true);
  });

  it("leaves nothing behind", () => {
    create().dispose();
    expect(ui.item.disposed).toBe(true);
    expect(ui.commands.size).toBe(0);
    expect(ui.editorChanged.listeners.size + ui.settingsChanged.listeners.size).toBe(0);
  });
});
