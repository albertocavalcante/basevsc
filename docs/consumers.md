# What the first two extensions need

Read on 2026-12-22 from GitHub `main`: GVY at `7b79776`, Sky at `56ccbbe`. Sky has since merged [#539](https://github.com/albertocavalcante/sky/pull/539), which fixes its missing start limit, `--stdio` and working directory in its own code; the Sky column describes the version before that.

## Where they disagree

| Need                                   | GVY                                                   | Sky                                                                                                                                            | This library                                                         |
| -------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Launch command                         | `java`, with JVM arguments before `-jar`              | `skyls` from a setting or PATH; `-v` in debug mode                                                                                             | `launch()` returns command, arguments, environment and directory     |
| `--stdio`                              | Not passed                                            | Was added by the client library, and `skyls` exits when it sees it. Not passed since [#539](https://github.com/albertocavalcante/sky/pull/539) | Never added: the server gets exactly the arguments from `launch()`   |
| Settings on a crash restart            | JVM arguments rebuilt by editing a shared array       | Old values reused                                                                                                                              | `launch()` runs for **every** start                                  |
| Start timeout                          | Setting; `0` turns it off                             | **None**                                                                                                                                       | Required, 30 s default, 10 min maximum, no "off"                     |
| What the timeout covers                | Only the client's start, not finding Java             | Nothing                                                                                                                                        | Everything from `launch()` to the `initialize` answer                |
| Timeout on a crash restart             | **None**                                              | **None**                                                                                                                                       | Same as any start                                                    |
| Stop or restart during a start         | Waits for the timeout                                 | Waits forever                                                                                                                                  | Cancels the start                                                    |
| Several restarts at once               | Each one runs                                         | Each one runs                                                                                                                                  | The latest wins                                                      |
| Crash restarts                         | 4 in 3 minutes, by the client library                 | Same                                                                                                                                           | 4, counted again after 3 stable minutes                              |
| Server that crashes on its first start | Retried by the client library                         | Same                                                                                                                                           | Fails at once with the reason                                        |
| Ignores shutdown                       | Client library kills it after about 4 s               | Same                                                                                                                                           | Shutdown 2 s, SIGTERM 1 s, SIGKILL                                   |
| Children of the server                 | Only while the server is alive                        | Same                                                                                                                                           | Whole process group, also after the server exits (macOS and Linux)   |
| Working directory                      | Extension storage                                     | Workspace folder                                                                                                                               | Extension storage unless `launch()` says otherwise                   |
| Environment                            | Three JVM variables removed                           | Inherited                                                                                                                                      | Inherited, or replaced by `launch()`                                 |
| stderr                                 | Own parser for log levels                             | Every line is an error                                                                                                                         | `stderr` option; every line is info by default                       |
| Middleware                             | Six hooks, some tied to one connection                | None                                                                                                                                           | `client(session)` builds the options for each server                 |
| Before each start                      | Status and progress handlers, an extra client feature | None                                                                                                                                           | `onWillStart`, and `features` in the client options                  |
| After each start                       | Listeners that refresh tests and set a context key    | None                                                                                                                                           | `onDidStart`                                                         |
| When a connection ends                 | Pending symbol retries are dropped                    | None                                                                                                                                           | `session.signal` aborts                                              |
| Failed start                           | Popup and a rejected promise                          | Status bar                                                                                                                                     | A `failed` state with a reason; the extension decides how to show it |

## What GVY uses the raw client for

`initializeResult`, `sendRequest`, `sendNotification`, `onNotification`, `onProgress`, `onDidChangeState`, `isRunning` and `registerFeature`. A session offers the first five. The server's own state and the `features` option cover the rest, so no raw client is needed.

## Behaviour that changes when they move

- **GVY:** `groovy.server.startTimeoutSeconds: 0` can no longer mean "no limit". The extension can map it to the 10-minute maximum.
- **GVY:** finding and checking Java now counts towards the start timeout.
- **Sky:** its minimum VS Code version rises from 1.85 to 1.144, the version GVY already requires. The minimum is meant to keep moving up.
- **Sky:** since #539 `skyls` runs in the home directory; here it would run in extension storage. A relative `server.path` is refused instead of resolved, and a relative `SKY_CONFIG` resolves against that directory.
- **Sky:** a wrapper script that does not `exec` is no longer a gap on macOS. The library ends the whole process group.
- **Both:** they must use `vscode-languageclient` 12. See the risk below.
- **Both:** a server that crashes before it ever worked is not retried.
- **Both:** `<id>.trace.server` only has an effect while the log level of the output channel is Trace, and "off" then means "messages". This comes with client 12.
- **Both:** on macOS and Linux the server runs in its own process group, and anything left in that group is killed when it exits. A daemon meant to outlive the server must start its own session; whether GVY's Gradle daemons do was not tested.

## Risk of moving to `vscode-languageclient` 12

| Extension | From | Risk   | Why                                                                                                                                                                                                                                                                                      |
| --------- | ---- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GVY       | 11   | Low    | The published type definitions of 11.0.1 and 12.0.0 are identical. Only two code files differ, both for glob patterns. GVY's lockfile resolves to 11.0.1. An earlier version of this library's client tests passed on both (2026-12-22). Check file-operation and file-watching patterns |
| Sky       | 9    | Medium | Version 10 brought the breaking changes: channels must be `LogOutputChannel` (Sky's already is), the package uses `exports` (check `moduleResolution`), and some protocol types changed. Sky uses little of the API. It also needs a newer minimum VS Code                               |

Neither extension was built or run with version 12.
