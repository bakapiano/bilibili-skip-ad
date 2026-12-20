// Test-only bridge to the TypeScript Tampermonkey adapters in src/adapters/userscript/.
// esbuild bundles them on the fly while shared core imports stay bound to the checked-in
// extension/lib/*.js and extension/asr/*.js modules, so tests share module instances.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

const sharedCoreAsCompiledLib = {
  name: "shared-core-as-compiled-lib",
  setup(builder) {
    builder.onResolve({ filter: /\/core\/(asr\/)?[\w-]+\.js$/ }, (args) => {
      const match = args.path.match(/\/core\/(asr\/)?([\w-]+\.js)$/);
      const folder = match[1] ? "extension/asr" : "extension/lib";
      return { path: pathToFileURL(path.join(repoRoot, folder, match[2])).href, external: true };
    });
  },
};

const entry = ["runtime", "storage", "asr-resources", "asr-assets", "model-fetch", "network"]
  .map((name) => `export * from "./src/adapters/userscript/${name}.ts";`)
  .join("\n");

const result = await build({
  stdin: {
    contents: entry,
    resolveDir: repoRoot,
    sourcefile: "userscript-test-entry.ts",
    loader: "ts",
  },
  absWorkingDir: repoRoot,
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  logLevel: "silent",
  plugins: [sharedCoreAsCompiledLib],
});

const mod = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
);

export const {
  UserscriptRuntime,
  SETTINGS_KEY,
  GMStore,
  readAsrResource,
  loadAsrResources,
  AsrResourceGate,
  ASR_ASSETS,
  ASR_ASSET_BASE,
  asrAssetUrl,
  createModelFetch,
  createGMFetch,
  allowedTarget,
} = mod;
