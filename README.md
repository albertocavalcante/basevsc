# basevsc

The shared base of my VS Code extensions. Each part is imported on its own, so an extension only gets the dependencies of the parts it uses.

| Part             | What it does                                    | Needs                                                  |
| ---------------- | ----------------------------------------------- | ------------------------------------------------------ |
| `basevsc/server` | Starts, stops and restarts the language server. | `vscode-languageclient` 12, installed by the extension |

Code belongs here once two extensions need it.

## Installing it

Each version is a tarball on the [releases page](https://github.com/albertocavalcante/basevsc/releases). Add its URL to the extension's `package.json`, then run `pnpm install`:

```json
"dependencies": {
  "basevsc": "https://github.com/albertocavalcante/basevsc/releases/download/v0.1.0-alpha.1/basevsc-0.1.0-alpha.1.tgz",
  "vscode-languageclient": "^12.0.0"
}
```

pnpm and npm record the tarball's SHA-512 in the lockfile, so commit it. Later installs from that lockfile fail if the file changes.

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

## Working on it

```bash
pnpm check
```

All decisions about the server are in [`src/server/lifecycle.ts`](src/server/lifecycle.ts), a pure function. The tests explore every state it can reach and plant bugs that the exploration must catch. To change behaviour, change that function and its rules in [`test/explore.ts`](test/explore.ts) first. `src/server/runtime.ts` only carries out what it decides.

| Part      | Tested with                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------- |
| Lifecycle | Every reachable state, plus planted bugs                                                                      |
| Runtime   | Random event orders with a fake process and clock                                                             |
| Processes | Real processes and a [fake server](src/server/testing/fake-server.ts) that hangs, crashes and ignores signals |
| Client    | The real `vscode-languageclient` 12, with a stand-in for the `vscode` module                                  |

CI runs on Linux, macOS and Windows. **Not tested yet:** running inside VS Code, and on Windows a server that closes its pipes but keeps running, or one behind a wrapper script.

### Releasing

Change `version` in `package.json` and the URL above through a pull request, then push the matching tag, such as `v0.1.0-alpha.1`. The [release workflow](.github/workflows/release.yml) runs every check, tries the package (`pnpm package`) and publishes it. `private` stays `true`, so nothing can reach npm by accident.

More: [design](docs/design.md) and [what GVY and Sky need](docs/consumers.md).

## Licence

[Apache-2.0](LICENSE)
