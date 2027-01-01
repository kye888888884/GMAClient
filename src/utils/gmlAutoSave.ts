type Diagnostic = {
  severity?: "error" | "warning" | "info";
  from?: number;
  to?: number;
  column?: number;
  code?: string;
  group?: string;
  message?: string;
  line?: number;
};
type Source = { relativePath?: string; scriptName?: string; code: string };
type Result = { ok: boolean; diagnostics: Diagnostic[] };

// An editor aborts its lint signal on every edit, document switch and unmount.
// Share only that live request, never a project-wide cache keyed by filename.
const live = new Set<Source & { result: Promise<Result> }>();

async function request(source: Source, signal: AbortSignal): Promise<Result> {
  const response = await fetch("/local/gml/diagnostics", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(source), signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
  });
  if (!response.ok) throw new Error("GML 진단 요청 실패");
  return response.json();
}

export function lintGml(source: Source, signal: AbortSignal) {
  const item = { ...source, result: request(source, signal) };
  live.add(item);
  const remove = () => live.delete(item);
  signal.addEventListener("abort", remove, { once: true });
  item.result.then(data => { if (!data?.ok) remove(); }, remove);
  return item.result;
}

const risks = new Set([
  "syntax", "parse-error", "global-self", "invalid-operation", "undeclared-global",
  "undeclared-variable", "missing-argument", "too-many-arguments", "argument-type",
  "argument-evaluation-order", "mixed-operators", "shadowed-native"
]);

export function blocksGmlAutoSave(diagnostic: Diagnostic) {
  if (diagnostic.severity === "info") return false;
  return diagnostic.severity !== "warning" || risks.has(diagnostic.code ?? "") ||
    /^(?:compile|runtime)/i.test(diagnostic.group ?? "");
}

export async function checkGmlAutoSave(relativePath: string, code: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const current = Array.from(live).reverse().find(item => item.relativePath === relativePath && item.code === code);
  // Cancelling a save must release the writer immediately without cancelling
  // the editor's own diagnostics (e.g. Ctrl+S while lint is still running).
  const data = current ? await new Promise<Result>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    current.result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  }) : await request({ relativePath, code }, signal);
  if (!data?.ok || !Array.isArray(data.diagnostics)) return "GML 진단을 완료하지 못했습니다.";
  const issue = data.diagnostics.find(blocksGmlAutoSave);
  if (!issue) return null;
  const location = relativePath.split("/").pop() + (issue.line ? " · " + issue.line + "행" : "");
  return location + " · " + (issue.message || "GML 오류");
}
