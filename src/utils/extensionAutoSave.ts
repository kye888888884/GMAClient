import { checkGmlAutoSave } from "./gmlAutoSave.ts";

export async function checkExtensionAutoSave(path: string, code: string, signal: AbortSignal) {
  if (/\.gml$/i.test(path)) return checkGmlAutoSave(path, code, signal);
  if (!/\.js$/i.test(path)) return null;
  // Parse extension scripts without executing project code in the editor.
  const { parse } = await import("@babel/parser");
  try {
    parse(code, { sourceType: "unambiguous" });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "JavaScript 문법 오류";
  }
}
