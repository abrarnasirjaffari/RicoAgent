#!/usr/bin/env node
/**
 * Ensures the local Next.js dev server is reachable on http://127.0.0.1:3000
 * for `tauri dev`. If already running, reuses it instead of colliding on :3000.
 */
import { spawn } from "node:child_process";

const DEV_URL = "http://127.0.0.1:3000/desktop";

async function isServerUp() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(DEV_URL, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok || res.status < 500;
  } catch {
    return false;
  }
}

async function main() {
  if (await isServerUp()) {
    console.log(`[rico] Reusing running Next.js dev server at ${DEV_URL}`);
    process.exit(0);
  }

  console.log("[rico] Starting Next.js dev server on http://127.0.0.1:3000...");
  const nextBin = process.platform === "win32" ? "npx.cmd" : "npx";
  const child = spawn(nextBin, ["next", "dev", "-H", "127.0.0.1", "-p", "3000"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  child.on("exit", (code) => {
    process.exit(code ?? 0);
  });

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      child.kill(sig);
    });
  }
}

main();
