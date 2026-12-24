import { z } from "zod";
import { PNG } from "pngjs";
import { tool } from "./registry.js";
import { imageResult } from "../agentVisual.js";

const shaderPreviewTool = tool(
  "shader_preview",
  "셰이더를 브라우저 WebGL(2D 또는 가상 3D 씬: 컬러·G-Buffer·그림자 맵)에서 직접 렌더링해 PNG 이미지와 컴파일 오류·밝기 통계를 반환한다. 이미지는 사용자 채팅에도 표시된다. 조명·그림자·SSAO는 mode='3d'를 쓴다. 단, 가상 WebGL 씬이므로 프로젝트 Draw_*.gml의 DX11 투영 행렬·섀도우 맵 Y반전·깊이 버퍼 동작은 검증하지 못한다.",
  {
    name: z.string().min(1).max(128).describe("프로젝트 셰이더 리소스 이름 (예: shdSSAO)"),
    mode: z.enum(["auto", "2d", "3d"]).optional().describe("미리보기 뷰 모드 (기본 auto: 조명/G-Buffer/노멀 셰이더는 3d)"),
    passMode: z.enum(["auto", "mesh", "post"]).optional().describe("3D 적용 방식: mesh(3D 메시 직접), post(화면 전체 후처리)"),
    baseBuffer: z.enum(["color", "gbuffer", "shadow"]).optional().describe("post 모드에서 gm_BaseTexture에 넣을 가상 3D 버퍼"),
    composite: z.enum(["raw", "multiply", "add"]).optional().describe("post 모드 합성 방식 (SSAO/DirLight multiply는 multiply)"),
    elapsed: z.number().min(0).max(3600).optional().describe("u_time 경과 시간(초)"),
    width: z.number().int().min(128).max(420).optional().describe("렌더 너비 (기본 320)"),
    height: z.number().int().min(96).max(320).optional().describe("렌더 높이 (기본 216)"),
    uniforms: z.record(z.string(), z.union([z.number(), z.array(z.number()).max(4)])).optional().describe("테스트할 커스텀 유니폼 값"),
    camera: z.object({
      yaw: z.number().min(-180).max(180).optional(),
      pitch: z.number().min(-5).max(82).optional(),
      distance: z.number().min(40).max(500).optional()
    }).optional(),
    light: z.object({
      azimuth: z.number().min(-180).max(180).optional(),
      elevation: z.number().min(10).max(85).optional()
    }).optional()
  },
  null,
  async (ctx, args) => {
    if (typeof ctx.requestShaderPreview !== "function") {
      throw new Error("현재 환경에서는 브라우저 셰이더 미리보기 브리지를 사용할 수 없습니다.");
    }
    const response = await ctx.requestShaderPreview(args);
    if (!response || typeof response !== "object") {
      throw new Error("셰이더 미리보기 응답이 비어 있습니다.");
    }
    if (!response.ok) {
      return {
        ok: false,
        name: args.name,
        mode: response.mode,
        passMode: response.passMode,
        compileError: response.compileError || null,
        error: response.error || "셰이더 컴파일 또는 렌더링에 실패했습니다."
      };
    }
    const summary = {
      ok: true,
      name: args.name,
      mode: response.mode,
      passMode: response.passMode,
      baseBuffer: response.baseBuffer,
      composite: response.composite,
      width: response.width,
      height: response.height,
      stats: response.stats,
      ...(response.mode === "3d"
        ? { note: "가상 WebGL 3D 씬 검증 결과입니다. 프로젝트 Draw_*.gml의 실제 DX11 투영 행렬·섀도우 맵 Y반전·깊이 버퍼는 검증하지 못하므로 프리뷰만으로 런타임 버그를 단정하지 마세요." }
        : {})
    };
    if (typeof response.pngBase64 === "string" && response.pngBase64) {
      const pngBuffer = Buffer.from(response.pngBase64, "base64");
      const png = PNG.sync.read(pngBuffer);
      const modeTag = response.mode === "3d"
        ? `3D · ${response.passMode === "post" ? `${response.baseBuffer || "color"} → ${response.composite || "raw"}` : "메시"}`
        : "2D";
      return imageResult(summary, png, `${args.name} (${modeTag})`);
    }
    return summary;
  }
);

export const shaderPreviewTools = [shaderPreviewTool];
