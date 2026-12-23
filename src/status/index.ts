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

/** Something the user can do, offered in the tooltip and in the menu. */
export type StatusAction = ActionBase & (LinkedAction | MenuAction);

interface ActionBase {
  /** The name of a [product icon](https://code.visualstudio.com/api/references/icons-in-labels). */
  readonly icon: string;
  readonly label: string;
  readonly command: string;
  /** A few more words, shown only in the menu. */
  readonly description?: string;
  /** Neighbours with the same group stand together in the menu, under this heading. */
  readonly group?: string;
}

/** VS Code trusts a tooltip with whole commands, whatever their arguments, so it gets none. */
interface LinkedAction {
  readonly menuOnly?: false;
  readonly arguments?: never;
}

interface MenuAction {
  /** Keeps the action out of the tooltip. */
  readonly menuOnly: true;
  readonly arguments?: readonly unknown[];
}

export interface StatusItemOptions {
  /** Identifies the item. The command that opens its menu is `<id>.menu`. */
  readonly id: string;
  readonly name: string;
  /** Items with a higher number are further to the left. */
  readonly priority?: number;
  /** What the user can do now. Never empty, and asked again for every status and menu. */
  readonly actions: () => readonly StatusAction[];
  /** Asked again when the status, the active editor or a setting changes. Always visible without it. */
  readonly visible?: (editor: vscode.TextEditor | undefined) => boolean;
  /** The command that a click runs. Asked again when a setting changes. The menu without it. */
  readonly click?: () => string | undefined;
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
  const { id, name, priority, actions, visible = () => true, click } = options;
  const menu = `${id}.menu`;
  const item = vscode.window.createStatusBarItem(id, vscode.StatusBarAlignment.Left, priority);
  item.name = name;
  let current: Status = { kind: "stopped" };

  const updateClick = (): void => {
    item.command = click?.() ?? menu;
  };

  const updateVisibility = (): void => {
    if (visible(vscode.window.activeTextEditor)) {
      item.show();
    } else {
      item.hide();
    }
  };

  const set = (status: Status): void => {
    const look = looks[status.kind];
    item.tooltip = tooltip(name, status, actions()); // First, because `actions` may throw.
    current = status;
    item.text = `$(${status.icon ?? look.icon}) ${summary(name, status.text)}`;
    item.backgroundColor =
      look.background === undefined ? undefined : new vscode.ThemeColor(look.background);
    item.accessibilityInformation = { label: describe(name, status) };
    updateVisibility();
  };

  updateClick();
  set(current);
  const subscriptions = [
    item,
    vscode.commands.registerCommand(menu, () => openMenu(describe(name, current), actions())),
    vscode.window.onDidChangeActiveTextEditor(updateVisibility),
    vscode.workspace.onDidChangeConfiguration(updateVisibility),
    vscode.workspace.onDidChangeConfiguration(updateClick),
  ];

  return {
    set,
    dispose: () => {
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
    },
  };
}

/** `$(` in the text would show an icon. */
function summary(name: string, text: string | undefined): string {
  return text === undefined ? name : `${name}: ${text.replaceAll("$(", String.raw`\$(`)}`;
}

/** One line of words, because neither an icon nor a colour can be heard. */
function describe(name: string, { kind, text, detail }: Status): string {
  const state = looks[kind].text;
  const headline = text === undefined ? state : `${state}, ${text}`;
  const more = detail === undefined ? "" : `. ${detail.replaceAll(/\s+/gu, " ")}`;
  return `${name}: ${headline}${more}`;
}

/** Its links can run the actions they show and nothing else. */
function tooltip(
  name: string,
  { kind, text, detail, icon }: Status,
  actions: readonly StatusAction[]
): vscode.MarkdownString {
  const look = looks[kind];
  const links = actions.filter((action) => action.menuOnly !== true);
  const markdown = new vscode.MarkdownString("", true);
  markdown.isTrusted = { enabledCommands: links.map((action) => action.command) };
  markdown.appendMarkdown("**").appendText(name).appendMarkdown("**\n\n");
  markdown.appendMarkdown(`$(${icon ?? look.icon}) `).appendText(text ?? look.text);
  if (detail !== undefined) {
    markdown.appendMarkdown("\n\n").appendText(detail);
  }
  for (const [index, action] of links.entries()) {
    markdown.appendMarkdown(index === 0 ? "\n\n---\n\n" : " · ");
    markdown.appendMarkdown(`[$(${action.icon}) `).appendText(action.label);
    markdown.appendMarkdown(`](command:${action.command})`);
  }
  return markdown;
}

interface MenuItem extends vscode.QuickPickItem {
  /** Missing on a heading, which cannot be picked. */
  readonly action?: StatusAction;
}

async function openMenu(placeHolder: string, actions: readonly StatusAction[]): Promise<void> {
  const items = actions.flatMap((action, index): MenuItem[] => {
    const { icon, label, description = "", group } = action;
    const item = { label: `$(${icon}) ${label}`, description, action };
    return group === actions[index - 1]?.group
      ? [item]
      : [{ label: group ?? "", kind: vscode.QuickPickItemKind.Separator }, item];
  });
  const picked = await vscode.window.showQuickPick(items, { placeHolder });
  if (picked?.action !== undefined) {
    const { command, arguments: values = [] } = picked.action;
    await vscode.commands.executeCommand(command, ...values);
  }
}
