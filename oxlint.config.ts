import { defineConfig } from "oxlint";

/** From the categories that are mostly about taste. */
const extraRules = [
  "no-console",
  "no-empty",
  "no-empty-function",
  "no-param-reassign",
  "no-regex-spaces",
  "no-useless-assignment",
  "no-var",
  "prefer-const",
  "prefer-rest-params",
  "prefer-spread",
  "import/no-cycle",
  "import/no-duplicates",
  "typescript/adjacent-overload-signatures",
  "typescript/array-type",
  "typescript/ban-tslint-comment",
  "typescript/class-literal-property-style",
  "typescript/consistent-generic-constructors",
  "typescript/consistent-indexed-object-style",
  "typescript/consistent-type-assertions",
  "typescript/consistent-type-definitions",
  "typescript/dot-notation",
  "typescript/explicit-module-boundary-types",
  "typescript/method-signature-style",
  "typescript/no-dynamic-delete",
  "typescript/no-empty-object-type",
  "typescript/no-explicit-any",
  "typescript/no-inferrable-types",
  "typescript/no-invalid-void-type",
  "typescript/no-namespace",
  "typescript/no-non-null-assertion",
  "typescript/no-require-imports",
  "typescript/no-unnecessary-condition",
  "typescript/non-nullable-type-assertion-style",
  "typescript/prefer-find",
  "typescript/prefer-for-of",
  "typescript/prefer-function-type",
  "typescript/prefer-literal-enum-member",
  "typescript/prefer-optional-chain",
  "typescript/prefer-reduce-type-parameter",
  "typescript/prefer-regexp-exec",
  "typescript/prefer-return-this-type",
  "typescript/prefer-string-starts-ends-with",
  "typescript/unified-signatures",
  "typescript/use-unknown-in-catch-callback-variable",
  "unicorn/no-abusive-eslint-disable",
  "unicorn/prefer-node-protocol",
];

const errors = (names: readonly string[]): Record<string, "error"> =>
  Object.fromEntries(names.map((name) => [name, "error"]));

const off = {
  // The compiler already checks this, and the rule rejects exhaustive switches.
  "typescript/consistent-return": "off",
  // Node's and VS Code's own types are mutable.
  "typescript/prefer-readonly-parameter-types": "off",
  // Short remarks next to the code they explain are welcome.
  "no-inline-comments": "off",
} as const;

const processes = {
  group: ["child_process", "node:child_process"],
  message: "Start processes through src/server/process.ts, which also ends them.",
};

const timers = {
  group: ["timers", "timers/*", "node:timers", "node:timers/*"],
  message: "Use the clock, so that tests control time.",
};

export default defineConfig({
  ignorePatterns: ["/dist/", "/release/", "/test/fake-vscode.cjs"],
  options: { typeAware: true, denyWarnings: true, reportUnusedDisableDirectives: "error" },
  plugins: ["typescript", "oxc", "unicorn", "import", "promise", "node", "vitest"],
  // Whole categories, so that new rules apply as soon as Oxlint adds them.
  categories: { correctness: "error", suspicious: "error", perf: "error", pedantic: "error" },
  rules: {
    ...off,
    ...errors(extraRules),
    complexity: ["error", { max: 15, variant: "modified" }],
    "max-lines": ["error", { max: 350, skipBlankLines: true, skipComments: true }],
    "max-lines-per-function": ["error", { max: 50, skipBlankLines: true, skipComments: true }],
    "promise/always-return": ["error", { ignoreLastCallback: true }],
    // "no-empty-function" wants `() => undefined`.
    "unicorn/no-useless-undefined": [
      "error",
      { checkArguments: false, checkArrowFunctionBody: false },
    ],
    "typescript/ban-ts-comment": ["error", { minimumDescriptionLength: 10 }],
    "typescript/no-floating-promises": ["error", { checkThenables: true }],
    "typescript/restrict-plus-operands": [
      "error",
      {
        allowAny: false,
        allowBoolean: false,
        allowNullish: false,
        allowNumberAndString: false,
        allowRegExp: false,
      },
    ],
    "typescript/restrict-template-expressions": [
      "error",
      {
        allowAny: false,
        allowBoolean: false,
        allowNever: false,
        allowNullish: false,
        allowNumber: false,
        allowRegExp: false,
      },
    ],
    "typescript/return-await": ["error", "error-handling-correctness-only"],
    "typescript/strict-boolean-expressions": "error",
    "typescript/switch-exhaustiveness-check": "error",
  },
  overrides: [
    {
      files: ["test/**", "examples/**", "scripts/**"],
      rules: {
        // One `describe` or `activate` naturally holds a lot.
        "max-lines-per-function": "off",
        // Steps happen in order on purpose.
        "no-await-in-loop": "off",
        // Printing is what a script is for.
        "no-console": "off",
      },
    },
    {
      files: ["test/**"],
      rules: {
        // Fakes that work together belong together.
        "max-classes-per-file": "off",
        // The rules a test checks are long but flat lists.
        complexity: "off",
        // Test doubles are partial on purpose.
        "typescript/no-unsafe-type-assertion": "off",
        // "no-conditional-expect" covers what matters: an assertion that may not run.
        "vitest/no-conditional-in-test": "off",
        "vitest/no-standalone-expect": ["error", { additionalTestBlockFunctions: ["afterAll"] }],
      },
    },
    {
      // Which rules apply depends on the random state.
      files: ["test/runtime.random.test.ts"],
      rules: { "vitest/no-conditional-expect": "off" },
    },
    {
      // All timing goes through the clock and all processes through the spawner,
      // so that tests control them.
      files: ["src/**"],
      excludeFiles: ["src/server/clock.ts", "src/server/process.ts", "src/server/testing/**"],
      rules: {
        "no-restricted-globals": ["error", "setTimeout", "setInterval", "setImmediate"],
        "no-restricted-imports": ["error", { patterns: [processes, timers] }],
      },
    },
    {
      // Everything in the server part except the client adapter works without VS Code.
      files: ["src/server/**"],
      excludeFiles: [
        "src/server/index.ts",
        "src/server/client.ts",
        "src/server/process.ts",
        "src/server/testing/**",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              processes,
              timers,
              { group: ["vscode", "vscode-*", "**/client.ts", "**/index.ts"] },
            ],
          },
        ],
      },
    },
    {
      // An extension without a language server uses this part too.
      files: ["src/status/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          { patterns: [processes, timers, { group: ["vscode-*", "**/server/**"] }] },
        ],
      },
    },
    {
      // The lifecycle is pure.
      files: ["src/server/lifecycle.ts"],
      rules: { "no-restricted-imports": ["error", { patterns: [{ regex: ".*" }] }] },
    },
  ],
});
