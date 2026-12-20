import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import * as prettier from "prettier";

const root = fileURLToPath(new URL("../", import.meta.url));
const eslint = new ESLint({ cwd: root });

test("MIT declarations match and distributable archives retain the license", async () => {
  const license = await readFile(path.join(root, "LICENSE"), "utf8");
  assert.match(license, /^MIT License\n/);
  assert.match(license, /Copyright \(c\) 2026 bakapiano/);
  assert.equal(await readFile(path.join(root, "extension/LICENSE"), "utf8"), license);
  for (const [file, manifest] of [
    ["package.json", (data) => data],
    ["package-lock.json", (data) => data.packages[""]],
  ]) {
    assert.equal(
      manifest(JSON.parse(await readFile(path.join(root, file), "utf8"))).license,
      "MIT",
    );
  }
  assert.match(
    await readFile(path.join(root, "scripts/package-extension.ps1"), "utf8"),
    /Name -notin \$legalNotices/,
  );
  assert.match(await readFile(path.join(root, "server/deploy.ps1"), "utf8"), /'LICENSE',/);
  assert.match(
    await readFile(path.join(root, "server/deploy/install.sh"), "utf8"),
    /LICENSE\|package\.json/,
  );
});

test("ESLint covers all maintained JavaScript and TypeScript sources", async () => {
  async function sources(directory) {
    const files = [];
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      const relative = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await sources(relative)));
      } else if (/\.(?:js|jsx|cjs|mjs|ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        files.push(relative);
      }
    }
    return files;
  }

  const files = [
    "eslint.config.js",
    ...(await sources("src")),
    ...(await sources("scripts")),
    ...(await sources("server")),
    ...(await sources("tests")),
    "scripts/example.cjs",
    "scripts/example.mjs",
  ];
  for (const file of files) {
    assert.equal(await eslint.isPathIgnored(file), false, file);
    const config = await eslint.calculateConfigForFile(file);
    if (!/\.(?:ts|tsx)$/.test(file)) {
      assert.equal(config.rules["no-undef"][0], 2, file);
    }
    assert.equal(config.rules.curly[0], 2, file);
    assert.equal(config.rules["one-var"][0], 2, file);
  }
});

test("ESLint enforces explicit blocks, separate declarations and strict comparisons", async () => {
  const [result] = await eslint.lintText(
    "var first = 1, second = 2; if (first == second) console.log(first);",
    { filePath: "scripts/example.js" },
  );
  const rules = new Set(result.messages.map((message) => message.ruleId));
  for (const rule of ["no-var", "one-var", "eqeqeq", "curly"]) {
    assert.ok(rules.has(rule), rule);
  }
});

test("ESLint isolates Node, browser pages and extension worker globals", async () => {
  const cases = [
    ["scripts/example.js", "process.exitCode = 0;", "document"],
    ["server/site/stats.js", "document.title = location.hostname;", "process"],
  ];
  for (const [filePath, source, wrongGlobal] of cases) {
    const [valid] = await eslint.lintText(source, { filePath });
    assert.deepEqual(valid.messages, [], filePath);
    const [invalid] = await eslint.lintText(`${wrongGlobal}.example();`, { filePath });
    assert.ok(
      invalid.messages.some((message) => message.ruleId === "no-undef"),
      filePath,
    );
  }
});

test("temporary scripts and generated output stay outside maintained lint scope", async () => {
  for (const directory of [".tmp", "data", "runs", "dist", ".models", ".runtime"]) {
    assert.equal(await eslint.isPathIgnored(`${directory}/example.js`), true, directory);
  }
});

test("Prettier expands compressed statements and enforces the shared format", async () => {
  const config = await prettier.resolveConfig(path.join(root, "extension/content.js"));
  assert.equal(config.tabWidth, 2);
  assert.equal(config.printWidth, 100);
  assert.equal(config.endOfLine, "lf");
  const options = { ...config, parser: "babel" };
  const compressed = "function example(){const value=1;return value;}\r\n";
  assert.equal(await prettier.check(compressed, options), false);
  const formatted = await prettier.format(compressed, options);
  assert.equal(formatted, "function example() {\n  const value = 1;\n  return value;\n}\n");
  assert.equal(await prettier.check(formatted, options), true);
});

test("tsconfig.json enforces strict TypeScript, Preact JSX and erasable syntax", async () => {
  const tsconfig = JSON.parse(await readFile(path.join(root, "tsconfig.json"), "utf8"));
  assert.equal(tsconfig.compilerOptions.strict, true);
  assert.equal(tsconfig.compilerOptions.noEmit, true);
  assert.equal(tsconfig.compilerOptions.jsx, "react-jsx");
  assert.equal(tsconfig.compilerOptions.jsxImportSource, "preact");
  assert.equal(tsconfig.compilerOptions.isolatedModules, true);
  assert.equal(tsconfig.compilerOptions.verbatimModuleSyntax, true);
  assert.equal(tsconfig.compilerOptions.erasableSyntaxOnly, true);
  assert.deepEqual(tsconfig.include, ["src/**/*"]);
});

test("ESLint enforces TypeScript line-count, anti-stuffing, zero-any and complexity guardrails on src/", async () => {
  const tsConfig = await eslint.calculateConfigForFile("src/core/example.ts");
  assert.equal(tsConfig.rules["max-lines"][0], 2);
  assert.equal(tsConfig.rules["max-lines"][1].max, 450);
  assert.equal(tsConfig.rules["max-lines-per-function"][0], 2);
  assert.equal(tsConfig.rules["max-lines-per-function"][1].max, 120);
  assert.equal(tsConfig.rules["max-statements-per-line"][0], 2);
  assert.equal(tsConfig.rules["max-statements-per-line"][1].max, 1);
  assert.equal(tsConfig.rules["max-statements"][0], 2);
  assert.equal(tsConfig.rules["max-statements"][1], 40);
  assert.equal(tsConfig.rules.complexity[0], 2);
  assert.equal(tsConfig.rules.complexity[1], 15);
  assert.equal(tsConfig.rules["max-depth"][0], 2);
  assert.equal(tsConfig.rules["max-depth"][1], 4);
  assert.equal(tsConfig.rules["max-nested-callbacks"][0], 2);
  assert.equal(tsConfig.rules["max-nested-callbacks"][1], 3);
  assert.equal(tsConfig.rules["max-params"][0], 2);
  assert.equal(tsConfig.rules["max-params"][1], 5);
  assert.equal(tsConfig.rules["@typescript-eslint/no-explicit-any"][0], 2);
  assert.equal(tsConfig.rules["@typescript-eslint/ban-ts-comment"][0], 2);
  assert.equal(tsConfig.rules["@typescript-eslint/consistent-type-imports"][0], 2);
  assert.equal(tsConfig.rules["no-undef"][0], 0);

  const tsxConfig = await eslint.calculateConfigForFile("src/ui/settings/Example.tsx");
  assert.equal(tsxConfig.rules["max-lines-per-function"][0], 2);
  assert.equal(tsxConfig.rules["max-lines-per-function"][1].max, 150);
  assert.equal(tsxConfig.rules["max-statements"][0], 2);
  assert.equal(tsxConfig.rules["max-statements"][1], 50);

  const [bad] = await eslint.lintText(
    'import { Foo } from "./foo.js";\n// @ts-ignore\nexport function deep(a: any, b: number, c: number, d: number, e: number, f: number): number {\n  const x = 1; const y = 2;\n  if (a) { if (b) { if (c) { if (d) { if (e) { return x + y + f; } } } } }\n  return 0;\n}\n',
    { filePath: "src/core/example.ts" },
  );
  const rules = new Set(bad.messages.map((message) => message.ruleId));
  for (const rule of [
    "max-depth",
    "max-params",
    "max-statements-per-line",
    "@typescript-eslint/no-explicit-any",
    "@typescript-eslint/ban-ts-comment",
    "@typescript-eslint/no-unused-vars",
  ]) {
    assert.ok(rules.has(rule), `Expected rule ${rule} to trigger`);
  }
});

test("src/ TypeScript files contain zero eslint-disable bypasses for size, complexity or any rules", async () => {
  async function collectTs(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...(await collectTs(full)));
      } else if (/\.tsx?$/.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }
  const forbidden =
    /eslint-disable[^\n]*(?:max-lines|max-lines-per-function|max-statements|complexity|max-depth|max-nested-callbacks|max-params|no-explicit-any|ban-ts-comment)/;
  for (const file of await collectTs(path.join(root, "src"))) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(
      text,
      forbidden,
      `Forbidden guardrail eslint-disable in ${path.relative(root, file)}`,
    );
  }
});
