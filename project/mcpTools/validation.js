import { z } from "zod";
import { tool } from "./registry.js";
import { scanDependencies } from "./dependencyGraph.js";

export async function validateProject(ctx, files, compile = false) {
  const { sources, issues, incomplete, nodes, edges } = await scanDependencies(ctx);
  const requested = files ? [...new Set(files)] : [...sources.keys()];
  const diagnostics = [];
  let checked = 0, errors = 0, warnings = 0, skipped = 0;
  for (const file of requested.slice(0,30)) {
    ctx.signal?.throwIfAborted();
    const source = sources.get(file);
    if (!source) { skipped++; continue; }
    try {
      const rows = await ctx.diagnose({relativePath:file,code:source.code},()=>ctx.signal?.aborted);
      checked++;
      for (const {severity,line,column,message} of rows) {
        if (severity === "error") errors++;
        else if (severity === "warning") warnings++;
        else continue;
        if (diagnostics.length < 20 || (severity==="error" && errors<=20)) {
          diagnostics.push({file,severity,line,column,message:String(message).slice(0,300)});
        }
      }
    } catch { skipped++; }
  }
  skipped += Math.max(0,requested.length-30);
  for (const {to,file} of edges) {
    const model = nodes.get(to);
    if (model?.type === "model" && (!model.registered || model.state!=="built") && issues.length<100) issues.push({file,reason:"모델 빌드 필요 · "+to});
  }
  const edited = new Set(ctx.tx?.paths ?? []);
  issues.sort((a,b)=>Number(edited.has(b.file))-Number(edited.has(a.file)));
  const result = { checked, errors, warnings, skipped, incomplete:incomplete || issues.length>20, issues:issues.slice(0,20),
    diagnostics:diagnostics.sort((a,b)=>Number(b.severity==="error")-Number(a.severity==="error")).slice(0,20) };
  if (compile) result.build = errors ? {status:"skipped",reason:"GML 오류"} : await ctx.compileVm(ctx);
  return result;
}

export const validateTool = tool("project_validate",
  "프로젝트 참조와 저장된 GML을 진단한다. files는 상대 경로 배열. 생략 시 최대 30개. skipped·incomplete는 미검사, 컴파일·게임 실행은 하지 않는다.",
  {files:z.array(z.string().max(320)).min(1).max(30).optional()}, null,
  (ctx,{files})=>validateProject(ctx,files));

export function validationText(v) {
  const parts = ["GML "+v.checked+"개 검사", "오류 "+v.errors+"개", "경고 "+v.warnings+"개"];
  if (v.skipped) parts.push("미검사 "+v.skipped+"개");
  if (v.issues.length) parts.push("참조 확인 필요 "+v.issues.length+"건");
  if (v.incomplete) parts.push("일부 파일 확인 불가");
  if (v.build) parts.push("VM 컴파일 "+({passed:"성공",failed:"실패",skipped:"미확인"})[v.build.status]);
  const details = [v.build?.reason,...(v.build?.errors ?? []),
    ...v.diagnostics.map(d=>d.file+" ("+d.line+", "+d.column+") "+d.message),
    ...v.issues.map(i=>i.file+" · "+i.reason)].filter(Boolean).slice(0,5);
  return "\n\n---\n브리지 검증 · "+parts.join(" · ")+(details.length ? "\n\n    "+details.join("\n    ") : "");
}
