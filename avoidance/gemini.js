import { currentToken, remoteRequest, restoreLogin } from "../src/auth/remote.js";
import { geminiMode } from "../src/auth/gemini.js";

async function studioContents(contents) {
  if (typeof contents === "string") return [{ role: "user", parts: [{ text: contents }] }];
  // Studio produces JPEG references. The central agent accepts at most six
  // PNGs with a combined base64 length of 400,000 characters.
  const images = contents.flatMap(turn => turn.parts).filter(part => part.inlineData);
  if (images.length > 6) throw new Error("이미지가 6개를 초과했습니다. 새 대화에서 다시 시도하세요.");
  for (const part of images) {
    const { mimeType, data } = part.inlineData;
    if (mimeType !== "image/jpeg") throw new Error("지원하지 않는 첨부 형식입니다.");
    const blob = new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type: mimeType });
    const image = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("참조 이미지 변환을 시작할 수 없습니다.");
      for (let scale = 1; scale >= 0.05; scale *= 0.75) {
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const png = canvas.toDataURL("image/png").split(",")[1];
        if (png && png.length * images.length <= 400_000) {
          part.inlineData = { mimeType: "image/png", data: png };
          break;
        }
      }
      if (part.inlineData.mimeType !== "image/png") throw new Error("참조 이미지의 크기를 줄여 주세요.");
    } finally {
      image.close();
    }
  }
  return contents;
}

// Used only in the Studio AI panels. Never forward a personal key, the
// standalone server's URLs, or a BGM upload to the central endpoint.
export async function studioFetch(path, options = {}) {
  if (!currentToken()) await restoreLogin();
  const connected = geminiMode(!!currentToken()) === "server";
  if (path === "/api/gemini/status") return Response.json({ hasServerKey: connected });
  if (path !== "/api/gemini/chat" || options.method !== "POST") {
    throw new Error("이 요청은 현재 GMAssistant에서 지원되지 않습니다.");
  }
  if (!connected) throw new Error("GMAssistant에서 로그인하고 서버 요청을 선택한 후 새로고침하세요.");
  const { contents, systemInstruction, tools } = JSON.parse(options.body);
  return remoteRequest("/api/ai/gemini/generate", {
    method: "POST",
    signal: options.signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      feature: "general_agent", model: "gemini-helium",
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: await studioContents(contents),
      tools,
      generationConfig: { thinkingConfig: { thinkingLevel: "MEDIUM" } }
    })
  });
}
