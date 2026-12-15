import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");
const distDir = path.join(extRoot, "dist");
const isWatch = process.argv.includes("--watch");

mkdirSync(distDir, { recursive: true });

function copyStaticAssets() {
  copyFileSync(path.join(extRoot, "manifest.json"), path.join(distDir, "manifest.json"));
  copyFileSync(
    path.join(extRoot, "src", "popup", "popup.html"),
    path.join(distDir, "popup.html")
  );
}

/** @type {import('esbuild').BuildOptions} */
const buildOptions = {
  entryPoints: {
    background: path.join(extRoot, "src", "background.ts"),
    content: path.join(extRoot, "src", "content.ts"),
    popup: path.join(extRoot, "src", "popup", "popup.ts"),
  },
  outdir: distDir,
  bundle: true,
  format: "esm",
  target: "chrome120",
  sourcemap: isWatch,
  minify: !isWatch,
  alias: {
    "@rico/protocol": path.resolve(extRoot, "..", "packages", "protocol", "src", "index.ts"),
  },
};

copyStaticAssets();

if (isWatch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log("[rico-extension] Watching for changes -> extension/dist");
} else {
  await esbuild.build(buildOptions);
  console.log("[rico-extension] Built Manifest V3 bundle -> extension/dist");
}
