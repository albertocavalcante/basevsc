/** One status bar item: the same states, colours, tooltip and menu in every extension. */
import * as vscode from "vscode";

export interface Status {
  readonly kind: "ready" | "busy" | "warning" | "error" | "stopped";
  /** What is going on in a word or two, such as "Indexing". */
  readonly text?: string;
  /** More about it, for the tooltip and the menu. */
  readonly detail?: string;
  /** Replaces the usual icon of this kind, such as "eye" while watching files. */
  readonly icon?: string;
}

export interface StatusAction {
  /** The name of a [product icon](https://code.visualstudio.com/api/references/icons-in-labels). */
  readonly icon: string;
  readonly label: string;
  readonly command: string;
}

export interface StatusItemOptions {
  /** Identifies the item. The command that opens its menu is `<id>.menu`. */
  readonly id: string;
  readonly name: string;
  /** What the user can do now. Never empty, and asked again for every status and menu. */
  readonly actions: () => readonly StatusAction[];
  /** Asked again when the active editor or a setting changes. Always visible without it. */
  readonly visible?: (editor: vscode.TextEditor | undefined) => boolean;
}

export interface StatusItem {
  readonly set: (status: Status) => void;
  readonly dispose: () => void;
}

interface Look {
  readonly icon: string;
  readonly text: string;
  readonly background?: string;
}

const looks: Readonly<Record<Status["kind"], Look>> = {
  ready: { icon: "pass-filled", text: "Ready" },
  busy: { icon: "loading~spin", text: "Working" },
  warning: { icon: "warning", text: "Warning", background: "statusBarItem.warningBackground" },
  error: { icon: "error", text: "Error", background: "statusBarItem.errorBackground" },
  stopped: { icon: "stop-circle", text: "Stopped" }, // Often on purpose, so not an error.
};

/** Creates the item in the "stopped" state. */
export function createStatusItem(options: StatusItemOptions): StatusItem {
  const { id, name, actions, visible = () => true } = options;
  const menu = `${id}.menu`;
  const item = vscode.window.createStatusBarItem(id, vscode.StatusBarAlignment.Left);
  item.name = name;
  item.command = menu;
  let current: Status = { kind: "stopped" };

  const set = (status: Status): void => {
    current = status;
    const look = looks[status.kind];
    item.text = `$(${status.icon ?? look.icon}) ${summary(name, status.text)}`;
    item.tooltip = tooltip(name, status, actions());
    item.backgroundColor =
      look.background === undefined ? undefined : new vscode.ThemeColor(look.background);
    item.accessibilityInformation = { label: describe(name, status) };
  };

  const updateVisibility = (): void => {
    if (visible(vscode.window.activeTextEditor)) {
      item.show();
    } else {
      item.hide();
    }
  };

  const subscriptions = [
    item,
    vscode.commands.registerCommand(menu, () => openMenu(describe(name, current), actions())),
    vscode.window.onDidChangeActiveTextEditor(updateVisibility),
    vscode.workspace.onDidChangeConfiguration(updateVisibility),
  ];
  set(current);
  updateVisibility();

  return {
    set,
    dispose: () => {
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
    },
  };
}

function summary(name: string, text: string | undefined): string {
  return text === undefined ? name : `${name}: ${text}`;
}

/** One line of words, because neither an icon nor a colour can be heard. */
function describe(name: string, { kind, text, detail }: Status): string {
  const look = looks[kind];
  // Without its colour, a problem has to be called one.
  const isProblem = look.background !== undefined;
  const headline = isProblem && text !== undefined ? `${look.text}, ${text}` : (text ?? look.text);
  const more = detail === undefined ? "" : `. ${detail.replaceAll(/\s+/gu, " ")}`;
  return `${name}: ${headline}${more}`;
}

/** Its links can run the listed actions and nothing else. */
function tooltip(
  name: string,
  { kind, text, detail, icon }: Status,
  actions: readonly StatusAction[]
): vscode.MarkdownString {
  const look = looks[kind];
  const markdown = new vscode.MarkdownString("", true);
  markdown.isTrusted = { enabledCommands: actions.map((action) => action.command) };
  markdown.appendMarkdown("**").appendText(name).appendMarkdown("**\n\n");
  markdown.appendMarkdown(`$(${icon ?? look.icon}) `).appendText(text ?? look.text);
  if (detail !== undefined) {
    markdown.appendMarkdown("\n\n").appendText(detail);
  }
  for (const [index, action] of actions.entries()) {
    markdown.appendMarkdown(index === 0 ? "\n\n---\n\n" : " · ");
    markdown.appendMarkdown(`[$(${action.icon}) `).appendText(action.label);
    markdown.appendMarkdown(`](command:${action.command})`);
  }
  return markdown;
}

async function openMenu(placeHolder: string, actions: readonly StatusAction[]): Promise<void> {
  const picked = await vscode.window.showQuickPick(
    actions.map(({ icon, label, command }) => ({ label: `$(${icon}) ${label}`, command })),
    { placeHolder }
  );
  if (picked !== undefined) {
    await vscode.commands.executeCommand(picked.command);
  }
}
