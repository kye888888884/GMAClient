import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function convertBlend(req, res) {
  if (!req.file || !/\.blend$/i.test(req.file.originalname)) return res.status(400).json({ error: ".blend 파일이 필요합니다." });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gma-blend-"));
  try {
    await fs.writeFile(path.join(dir, "input.blend"), req.file.buffer);
    await fs.writeFile(path.join(dir, "export.py"), [
      "import bpy, os",
      "bpy.ops.export_scene.gltf(filepath=os.path.join(os.path.dirname(__file__), 'output.glb'), export_format='GLB')"
    ].join("\n"));
    await run(process.env.BLENDER_PATH || "blender", [
      "--background", "--factory-startup", "--disable-autoexec", "input.blend",
      "--python-exit-code", "1", "--python", "export.py"
    ], { cwd: dir, windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
    const glb = await fs.readFile(path.join(dir, "output.glb"));
    res.type("model/gltf-binary").send(glb);
  } catch (err) {
    const missing = err.code === "ENOENT" && err.syscall?.startsWith("spawn");
    res.status(missing ? 501 : 400).json({ error: missing ?
      "Blender가 없습니다. PATH 또는 BLENDER_PATH를 설정하거나 GLB로 내보내 주세요." :
      "Blender 변환 실패. 원본과 외부 참조를 확인하거나 GLB로 내보내 주세요." });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
