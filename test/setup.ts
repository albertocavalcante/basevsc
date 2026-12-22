import { registerHooks } from "node:module";

/**
 * Outside VS Code there is no `vscode` module, so the real language client gets
 * a small stand-in.
 */
registerHooks({
  resolve: (specifier, context, nextResolve) => {
    if (specifier === "vscode") {
      return { url: new URL("./fake-vscode.cjs", import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
