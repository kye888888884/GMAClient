import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { killProcessTree } from "./processKill.js";

// Use the CLI already installed by the launcher. Never execute a project-local
// binary, accept command arguments from the model or start the game runner.
export async function findCli() {
  const cache = process.env.npm_config_cache || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "npm-cache");
  if (!path.isAbsolute(cache)) return;
  const root = path.join(cache, "_npx");
  const versions = [];
  for (const id of await fs.readdir(root)) {
    if (!/^[a-f0-9]+$/i.test(id)) continue;
    const dir = path.join(root, id, "node_modules", "@gamemaker", "gm-cli");
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"));
      if (pkg.name !== "@gamemaker/gm-cli" || pkg.bin?.["gm-cli"] !== "dist/cli.js") continue;
      const file = path.join(dir, "dist", "cli.js");
      versions.push({ file, time: (await fs.stat(file)).mtimeMs });
    } catch { /* another package */ }
  }
  return versions.sort((a, b) => b.time - a.time)[0]?.file;
}

function runCompileProcess(cli, yyp, env, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [cli, "compile", "--errors-only", "--target", "windows", "--runtime", "vm", yyp],
      { cwd: os.tmpdir(), env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
    );
    let stdout = "";
    let stderr = "";
    let killed = false;
    const maxBytes = 1024 * 1024;
    const stop = () => {
      if (killed) return;
      killed = true;
      void killProcessTree(child);
    };
    const timer = setTimeout(stop, 90_000);
    const onAbort = () => stop();
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) stop();

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length + stderr.length > maxBytes) stop();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stdout.length + stderr.length > maxBytes) stop();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (code === 0 && !killed) {
        resolve({ stdout, stderr });
      } else {
        const err = new Error(`compile exited (${code})`);
        err.killed = killed;
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      }
    });
  });
}

export async function compileVm(ctx) {
  if (ctx.gameBusy()) return { status: "skipped", reason: "게임 실행 중" };
  const cli = await findCli().catch(() => null);
  if (!cli) return { status: "skipped", reason: "설치된 gm-cli를 찾지 못했습니다." };
  const yyp = ctx.assertSafeProjectPath(ctx.requireProjectYyp());
  const env = ctx.gmCli.getGmCliEnv();
  for (const key of Object.keys(env)) if (/API_KEY|TOKEN|SECRET|PASSWORD|NODE_OPTIONS/i.test(key)) delete env[key];
  try {
    await runCompileProcess(cli, yyp, env, ctx.signal);
    return { status: "passed" };
  } catch (error) {
    ctx.signal?.throwIfAborted();
    if (error.killed) return { status: "skipped", reason: "컴파일 시간 또는 출력 한도 초과" };
    const errors = [error.stdout, error.stderr].join("\n").split(/\r?\n/)
      .filter(line => /error|failed|exception|오류/i.test(line) && !/secret|token|key|license|https?:/i.test(line))
      .slice(0, 8).map(line => line.replaceAll(ctx.projectRoot, ".").replaceAll(os.homedir(), "~").slice(0, 300));
    return { status: "failed", errors };
  }
}
