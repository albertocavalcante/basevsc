# Design

The shared base of my VS Code extensions, so that a fix or an improvement lands once.

## Parts

One package with a separate entry for each part. Dependencies that only one part needs are optional peers, so an extension without a language server does not install `vscode-languageclient`. Code belongs here once two extensions need it. Split the package only if a part gets users who want nothing else.

## The server part

Extensions kept fixing the same language server bugs separately: a server that never answers blocks restart, a restart leaves two servers running, a crash loop never ends. This part fixes them once.

```mermaid
flowchart LR
  E["Extension"] --> I["index.ts<br/>public API"]
  I --> R["runtime.ts<br/>performs effects"]
  R -- event --> L["lifecycle.ts<br/>pure decisions"]
  L -- "state + effects" --> R
  R --> P["process.ts<br/>spawn, signal, kill"]
  R --> C["Connection<br/>client.ts, vscode-languageclient"]
```

### Decisions

- **All decisions are in one pure function.** `step(state, event)` returns the next state and the effects to perform. The tests explore every state it can reach, so there is no separate model that could drift from the code.
- **The library owns the process.** `vscode-languageclient` only gets the streams. It has no start timeout, and it throws when asked to stop a client that is still starting.
- **No raw client is exposed.** A session can send and receive messages, but only the runtime can start or stop a server.
- **A start timeout is required.** It has an upper bound and no "off".
- **Stopping takes at most 4 seconds:** 2 to shut down, 1 after SIGTERM, 1 after SIGKILL. VS Code gives `deactivate` about 5.
- **Nothing specific to one extension goes into the core.** If two extensions cannot share the runtime without switches for each, the runtime is the wrong thing to share.

### Limits

- The exploration covers decisions, not the adapters. Those are tested with real processes and random event orders.
- On Windows both signals end the process by force, because a console process there has none it can handle.
- On Windows, children still running once the server has exited are not ended, even after a clean shutdown.
- A script found on PATH whose interpreter is missing is reported as not found.
- On Windows, a `.cmd` or `.bat` file cannot be the server command, because that needs a shell.
- If a server stops in the middle of a message, `vscode-jsonrpc` keeps a 10 second timer running.

## Versions

Dependencies stay at their newest version, and extensions are upgraded with them. The exception is `@types/vscode`, which stays at the minimum VS Code version, so that using a newer API fails the type check.

The minimum is 1.107 because Antigravity 2.10 is built on it (December 2026). Raise both once Antigravity moves on.

[What GVY and Sky need](consumers.md) compares the extensions this was designed for.
