// A stand-in for the `vscode` module: just enough for the real language client
// to load, connect and stop. Events never fire and nothing is shown.
const { pathToFileURL, fileURLToPath } = require("node:url");

const disposable = () => ({ dispose() {} });

/** `onDidX` never fires; anything else that is missing is undefined. */
const withEvents = (known) =>
  new Proxy(known, {
    get: (target, name) =>
      !(name in target) && /^on(Did|Will)/u.test(String(name)) ? disposable : target[name],
  });

class EventEmitter {
  #listeners = new Set();
  event = (listener) => {
    this.#listeners.add(listener);
    return { dispose: () => this.#listeners.delete(listener) };
  };
  fire(value) {
    for (const listener of this.#listeners) listener(value);
  }
  dispose() {
    this.#listeners.clear();
  }
}

/** Messages the user would have seen. */
const shown = [];
const show = (message) => {
  shown.push(message);
  return Promise.resolve(undefined);
};

// Types the client extends or refers to while loading. The library copies the
// module's own properties, so they must all exist up front.
const unused = Object.fromEntries(
  [
    "CallHierarchyItem",
    "CancellationError",
    "CodeAction",
    "CodeActionKind",
    "CodeLens",
    "CompletionItem",
    "CompletionItemKind",
    "CompletionItemTag",
    "Diagnostic",
    "DiagnosticSeverity",
    "DiagnosticTag",
    "DocumentLink",
    "FileType",
    "InlayHint",
    "RelativePattern",
    "SymbolInformation",
    "SymbolKind",
    "SymbolTag",
    "TabInputCustom",
    "TabInputNotebook",
    "TabInputText",
    "TabInputTextDiff",
    "TextDocumentSaveReason",
    "TypeHierarchyItem",
  ].map((name) => [name, class {}])
);

module.exports = {
  ...unused,
  shown,
  version: "1.107.0",
  EventEmitter,
  CancellationTokenSource: class {
    token = { isCancellationRequested: false, onCancellationRequested: disposable };
    cancel() {}
    dispose() {}
  },
  Disposable: class {
    constructor(dispose) {
      this.dispose = dispose;
    }
  },
  LogLevel: { Off: 0, Trace: 1, Debug: 2, Info: 3, Warning: 4, Error: 5 },
  Uri: {
    file: (path) => ({ scheme: "file", fsPath: path, toString: () => pathToFileURL(path).href }),
    parse: (text) => ({ scheme: "file", fsPath: fileURLToPath(text), toString: () => text }),
  },
  env: withEvents({ appName: "Test", language: "en" }),
  languages: withEvents({
    createDiagnosticCollection: () => ({ set() {}, delete() {}, clear() {}, dispose() {} }),
    match: () => 0,
  }),
  window: withEvents({
    showErrorMessage: show,
    showWarningMessage: show,
    showInformationMessage: show,
    visibleTextEditors: [],
    tabGroups: withEvents({ all: [] }),
  }),
  workspace: withEvents({
    textDocuments: [],
    notebookDocuments: [],
    getConfiguration: () => ({ get: (_name, fallback) => fallback }),
  }),
};
