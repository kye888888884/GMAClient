import { sharedSource } from "../../../avoidance/sharedSource.js";
export async function loadBase() {
  if (!sharedSource.current) throw new Error("프로젝트를 먼저 선택하세요.");
  return sharedSource.current.current.pack;
}
export async function soundBytes(name: string) {
  if (!sharedSource.current) throw new Error("프로젝트를 먼저 선택하세요.");
  return sharedSource.current.readSound(name, AbortSignal.timeout(30000));
}
