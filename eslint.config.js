import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores([
    "**/node_modules/**",
    ".tmp/**",
    ".models/**",
    ".runtime/**",
    ".venv/**",
    "**/__pycache__/**",
    "data/**",
    "runs/**",
    "dist/**",
    "coverage/**",
    "extension/asr/**",
    "extension/lib/**",
    "extension/background.js",
    "extension/offscreen.js",
    "extension/options.js",
    "extension/popup.js",
    "extension/content.js",
    "extension/content-controller.js",
    "extension/player-core.js",
    "extension/timeline.js",
    "extension/player-panel.js",
    "extension/skip-notice.js",
    "extension/pet-state.js",
    "extension/pet.js",
    "extension/settings-ui.js",
    "extension/panel-ui.js",
    "prompt/data/**",
    "prompt/runs/**",
  ]),
  prettier,
  {
    name: "biliskip/javascript",
    files: ["**/*.{js,cjs,mjs,jsx}"],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: "latest",
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      curly: ["error", "all"],
      eqeqeq: ["error", "always"],
      "no-var": "error",
      "one-var": ["error", "never"],
      "prefer-const": "error",
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
    },
  },
  {
    name: "biliskip/typescript",
    files: ["src/**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: "latest",
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      curly: ["error", "all"],
      eqeqeq: ["error", "always"],
      "no-undef": "off",
      "no-var": "error",
      "one-var": ["error", "never"],
      "prefer-const": "error",
      "max-lines": ["error", { max: 450, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 120, skipBlankLines: true, skipComments: true }],
      "max-statements-per-line": ["error", { max: 1 }],
      "max-statements": ["error", 40],
      complexity: ["error", 15],
      "max-depth": ["error", 4],
      "max-nested-callbacks": ["error", 3],
      "max-params": ["error", 5],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-expect-error": "allow-with-description",
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-check": false,
        },
      ],
      "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
  {
    name: "biliskip/typescript-jsx",
    files: ["src/**/*.tsx"],
    rules: {
      "max-lines-per-function": ["error", { max: 150, skipBlankLines: true, skipComments: true }],
      "max-statements": ["error", 50],
    },
  },
  {
    name: "biliskip/typescript-declarations",
    files: ["src/**/*.d.ts"],
    rules: {
      "no-var": "off",
    },
  },
  {
    name: "biliskip/ts-core",
    files: ["src/core/**/*.ts", "src/types/**/*.ts"],
    languageOptions: {
      globals: { ...globals.worker },
    },
  },
  {
    name: "biliskip/ts-chrome-worker",
    files: ["src/adapters/chrome/background.ts"],
    languageOptions: {
      globals: { ...globals.worker, chrome: "readonly" },
    },
  },
  {
    name: "biliskip/ts-browser",
    files: [
      "src/player/**/*.ts",
      "src/ui/**/*.{ts,tsx}",
      "src/adapters/chrome/content.ts",
      "src/adapters/chrome/options.ts",
      "src/adapters/chrome/popup.ts",
      "src/adapters/chrome/offscreen.ts",
    ],
    languageOptions: {
      globals: { ...globals.browser, chrome: "readonly" },
    },
  },
  {
    name: "biliskip/ts-userscript",
    files: ["src/adapters/userscript/**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser, GM: "readonly" },
    },
  },
  {
    name: "biliskip/node",
    files: [
      "eslint.config.js",
      "scripts/**/*.{js,cjs,mjs}",
      "tests/**/*.{js,cjs,mjs}",
      "server/*.{js,cjs,mjs}",
      "prompt/**/*.{js,cjs,mjs}",
      "video/scripts/**/*.{js,cjs,mjs}",
      "video/tests/**/*.{js,cjs,mjs}",
    ],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    name: "biliskip/video-capture",
    files: [
      "scripts/e2e-browser.mjs",
      "scripts/e2e/**/*.mjs",
      "video/scripts/capture.mjs",
      "video/scripts/capture-pet.mjs",
    ],
    languageOptions: {
      globals: {
        document: "readonly",
        location: "readonly",
        scrollTo: "readonly",
        chrome: "readonly",
        window: "readonly",
        Element: "readonly",
        Event: "readonly",
      },
    },
  },
  {
    name: "biliskip/video-composition",
    files: ["video/src/**/*.js"],
    languageOptions: { globals: globals.browser },
  },
  {
    name: "biliskip/prompt-lab-browser",
    files: ["prompt/ui/*.js"],
    languageOptions: {
      globals: { ...globals.browser, process: "off", Buffer: "off", global: "off" },
    },
  },
  {
    name: "biliskip/prompt-browser-e2e",
    files: ["prompt/tests/browser-e2e.mjs"],
    languageOptions: {
      globals: { document: "readonly", innerWidth: "readonly" },
    },
  },
  {
    name: "biliskip/extension-worker",
    files: ["extension/background.js", "extension/lib/**/*.js"],
    languageOptions: {
      globals: { ...globals.worker, chrome: "readonly" },
    },
  },
  {
    name: "biliskip/browser",
    files: [
      "extension/content.js",
      "extension/content-controller.js",
      "extension/player-core.js",
      "extension/timeline.js",
      "extension/options.js",
      "extension/popup.js",
      "extension/player-panel.js",
      "extension/skip-notice.js",
      "extension/player-assets.js",
      "extension/pet.js",
      "extension/pet-state.js",
      "extension/pet-assets.js",
      "extension/lib/pet-crop.js",
      "extension/lib/pet-settings-view.js",
      "extension/offscreen.js",
      "extension/asr/engine.js",
      "extension/asr/pool.js",
      "extension/asr/cues.js",
      "server/site/stats.js",
      "server/site/assets/navigation.js",
      "store/pet-preview/preview.js",
    ],
    languageOptions: {
      globals: { ...globals.browser, chrome: "readonly" },
    },
  },
  {
    files: ["extension/asr/worker.js"],
    languageOptions: { globals: globals.worker },
  },
  {
    name: "biliskip/classic-scripts",
    files: [
      "extension/content.js",
      "extension/content-controller.js",
      "extension/player-core.js",
      "extension/timeline.js",
      "extension/player-panel.js",
      "extension/skip-notice.js",
      "extension/player-assets.js",
      "extension/pet.js",
      "extension/pet-state.js",
      "extension/pet-assets.js",
      "server/site/stats.js",
      "server/site/assets/navigation.js",
      "store/pet-preview/preview.js",
    ],
    languageOptions: { sourceType: "script" },
  },
]);
