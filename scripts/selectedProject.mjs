import path from "node:path";
import { projectArgument, projectPath } from "../project/localConfig.js";
import { readWorkspaceConfig, resolveProject } from "../project/projectPath.js";

// Read a selection without activating the workspace, saving history or creating a cache.
export function selectedProject({ optional = false, explicit = false } = {}) {
  const input = explicit ? projectArgument() : projectPath || readWorkspaceConfig().lastProjectPath;
  if (!input) {
    if (optional) return null;
    throw new Error(explicit ? "작업 대상은 --project 인자로 지정하세요." :
      "프로젝트를 선택하세요. --project <폴더 또는 .yyp>, GM_PROJECT_DIR 또는 프로젝트 허브를 사용하세요.");
  }
  return resolveProject(path.resolve(input));
}
