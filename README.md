# basevsc

The shared base of my VS Code extensions. Each part is imported on its own, so an extension only gets the dependencies of the parts it uses.

| Part             | What it does                                                              | Needs                                                  |
| ---------------- | ------------------------------------------------------------------------- | ------------------------------------------------------ |
| `basevsc/server` | Starts, stops and restarts the language server.                           | `vscode-languageclient` 12, installed by the extension |
| `basevsc/status` | Shows the extension's state in the status bar, with a tooltip and a menu. |                                                        |

Code belongs here once two extensions need it.

## Installing it

Each version is a tarball on the [releases page](https://github.com/albertocavalcante/basevsc/releases). Add its URL to the extension's `package.json`, then run `pnpm install`:

```json
"dependencies": {
  "basevsc": "https://github.com/albertocavalcante/basevsc/releases/download/v0.1.0-alpha.4/basevsc-0.1.0-alpha.4.tgz",
  "vscode-languageclient": "^12.0.0"
}
```

pnpm and npm record the tarball's SHA-512 in the lockfile, so commit it. Later installs from that lockfile fail if the file changes. From `v0.1.0-alpha.3` on, GitHub also refuses to change the files or move the tag of a published release.

Why not another way:

- **npm:** too early, while the API still changes.
- **A Git dependency:** the repository has no built files. Building on install would not help, because pnpm skips a dependency's build unless the extension allows it.
- **GitHub Packages:** needs a token to install even a public package.

## `basevsc/server`

```ts
import { createLanguageServer } from "basevsc/server";

const server = createLanguageServer({
  id: "starlark",
  name: "Starlark Language Server",
  context,
  log,
  startTimeoutSeconds: () => 30,
  launch: () => ({ command: "skyls", args: [] }),
  client: () => ({ documentSelector: [{ language: "starlark" }] }),
});
void server.start(); // Awaiting it in `activate` would delay `deactivate`.
```

Complete examples: [Sky](examples/sky.ts) and [GVY](examples/gvy.ts).

### What it guarantees

- At most one server runs at a time, and the latest request wins.
- A server that never answers is stopped after the start timeout. Stop and restart do not wait for it.
- A server that ignores shutdown gets SIGTERM, then SIGKILL, within 4 seconds in total. Its children are killed too.
- A server that crashes after it worked is restarted up to 4 times, with fresh settings each time. One that never worked is not retried.
- The server runs outside the workspace unless you choose a directory.

## `basevsc/status`

```ts
import { createStatusItem } from "basevsc/status";

const status = createStatusItem({
  id: "groovy.status",
  name: "Groovy",
  visible: (editor) => editor?.document.languageId === "groovy",
  actions: () => [
    { icon: "output", label: "Open Logs", command: "groovy.openLogs" },
    { icon: "debug-restart", label: "Restart Server", command: "groovy.restartServer" },
  ],
});
context.subscriptions.push(status);
status.set({ kind: "busy", text: "Indexing", detail: "23 of 456 files" });
```

- `ready`, `busy`, `warning`, `error` and `stopped` look the same in every extension. `icon` replaces the usual one.
- The actions fill both the tooltip and the menu that opens on click. The tooltip can run nothing else.
- For a longer menu, an action can have a `description` and a `group`. `menuOnly` keeps it out of the tooltip, and only such an action can have `arguments`.
- `click` returns another command for the click, for example from a setting. The menu stays available as the command `<id>.menu`.
- Screen readers get the state in words.

[The GVY example](examples/gvy-status.ts) uses all the options for the menu and the click.

## Working on it

```bash
pnpm check
```

All decisions about the server are in [`src/server/lifecycle.ts`](src/server/lifecycle.ts), a pure function. The tests explore every state it can reach and plant bugs that the exploration must catch. To change behaviour, change that function and its rules in [`test/explore.ts`](test/explore.ts) first. `src/server/runtime.ts` only carries out what it decides.

| Part       | Tested with                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| Lifecycle  | Every reachable state, plus planted bugs                                                                      |
| Runtime    | Random event orders with a fake process and clock                                                             |
| Processes  | Real processes and a [fake server](src/server/testing/fake-server.ts) that hangs, crashes and ignores signals |
| Client     | The real `vscode-languageclient` 12, with a stand-in for the `vscode` module                                  |
| Status bar | A stand-in for the `vscode` module, and by hand in VS Code 1.148                                              |

CI runs on Linux, macOS and Windows. Sky's extension ran the server part of `v0.1.0-alpha.1` in VS Code 1.107 and 1.148 on macOS. **Not tested yet:** the status bar with a real screen reader, on Linux and Windows, and in VS Code 1.107; the server part inside VS Code on Linux and Windows; and on Windows a server that closes its pipes but keeps running, or one behind a wrapper script.

### Releasing

Change `version` in `package.json` and the URL above through a pull request, then push the matching tag, such as `v0.1.0-alpha.4`. The [release workflow](.github/workflows/release.yml) runs every check, tries the package (`pnpm package`) and publishes it. The files of a published version are final, so fix a bad one with a new version. `private` stays `true`, so nothing can reach npm by accident.

More: [design](docs/design.md) and [what GVY and Sky need](docs/consumers.md).

## Licence

[MIT](LICENSE). Versions up to `v0.1.0-alpha.4` were released under Apache-2.0.

The package contains no third-party code. An extension that bundles it must ship this licence text. With `basevsc/server` it also bundles `vscode-languageclient` and its dependencies, whose licence texts it must ship too.
