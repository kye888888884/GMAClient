import { assetRequest, remoteRequest } from "../auth/remote";
export async function pixelRequest(baseUrl, apiKey, path, { body, signal } = {}) {
  const response = await assetRequest(baseUrl, apiKey, path, {
    signal,
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `요청 실패 (${response.status})`);
  return data;
}

export function submitPixelJob(baseUrl, apiKey, prompt, options, signal) {
  return pixelRequest(baseUrl, apiKey, "/api/jobs", { body: { type: "pixel", prompt, options }, signal });
}

export async function fetchImageCredits(signal) {
  const response = await remoteRequest("/ai/credits", { signal });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || "이미지 크레딧 정보를 불러오지 못했습니다.");
  return data.image;
}

export function sheetGrid(width, height, count, frameWidth, frameHeight) {
  const grids = [];
  for (let cols = count; cols >= 1; cols -= 1) {
    const rows = count / cols;
    if (Number.isInteger(rows) && width % cols === 0 && height % rows === 0) {
      grids.push({ cols, rows, score: Math.abs(Math.log((width / cols) / (height / rows) / (frameWidth / frameHeight))) });
    }
  }
  const square = Math.ceil(Math.sqrt(count));
  if (square * square !== count && width % square === 0 && height % square === 0) {
    grids.push({ cols: square, rows: square,
      score: Math.abs(Math.log(width / height / (frameWidth / frameHeight))) + 0.05 });
  }
  return grids.sort((a, b) => a.score - b.score)[0] ?? { cols: count, rows: 1 };
}

async function decodeImageBlob(blob, mimeType, signal) {
  let bitmapError = null;
  if (typeof createImageBitmap === "function" && !mimeType.includes("svg")) {
    try {
      return await createImageBitmap(blob);
    } catch (error) {
      bitmapError = error;
    }
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "sync";
    img.src = objectUrl;
    await new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });
      img.onload = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      img.onerror = () => {
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("이미지 요소로 디코딩하지 못했습니다."));
      };
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!(w > 0 && h > 0)) {
      throw new Error("디코딩된 이미지 크기가 0입니다.");
    }
    return {
      width: w,
      height: h,
      source: img,
      close() {}
    };
  } catch (fallbackError) {
    if (fallbackError?.name === "AbortError") throw fallbackError;
    const detail = bitmapError instanceof Error ? `${bitmapError.message} / ` : "";
    throw new Error(`이미지 디코딩 실패 (${mimeType || "unknown"}, ${blob.size}B): ${detail}${fallbackError?.message || String(fallbackError)}`);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function sliceGeneratedFrames(result, { baseUrl, apiKey, frameCount, width, height, signal }) {
  async function load(value) {
    const source = typeof value === "string" ? value
      : value.imageUrl ?? (value.base64 && `data:image/png;base64,${value.base64.replace(/^data:image\/[^;]+;base64,/, "")}`);
    if (!source) throw new Error("응답에 생성 이미지가 없습니다.");
    const url = /^[a-z]+:|^\//i.test(source) ? source : `data:image/png;base64,${source}`;
    const base = new URL(`${baseUrl}/`, window.location.href);
    const absolute = new URL(url, base);
    const response = await fetch(absolute, { signal, credentials: "omit" });
    if (!response.ok) throw new Error(`생성 이미지를 불러오지 못했습니다. (HTTP ${response.status})`);
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    const blob = await response.blob();
    if (!blob.size) throw new Error("생성 이미지 응답이 비어 있습니다.");
    const effectiveType = contentType || String(blob.type || "").toLowerCase();
    if (effectiveType && !effectiveType.startsWith("image/") && !effectiveType.includes("octet-stream")) {
      throw new Error(`예상하지 못한 이미지 응답 형식입니다. (${effectiveType}, ${blob.size}B)`);
    }
    return decodeImageBlob(blob, effectiveType, signal);
  }
  const separate = Array.isArray(result.frames) && result.frames.length > 0;
  const sources = separate ? result.frames : [result.imageUrl ?? (result.base64 ? { base64: result.base64 } : result.resultUrl)];
  const frames = [];
  for (const source of sources) {
    if (!source) throw new Error("응답에 생성 이미지가 없습니다.");
    const image = await load(source);
    try {
      const { cols, rows } = separate ? { cols: 1, rows: 1 } : sheetGrid(image.width, image.height, frameCount, width, height);
      if (image.width < cols || image.height < rows) throw new Error(`프레임을 나누기에 이미지가 너무 작습니다. (${image.width}x${image.height})`);
      const canvas = document.createElement("canvas");
      const cellWidth = image.width / cols;
      const cellHeight = image.height / rows;
      canvas.width = Math.max(1, Math.floor(cellWidth));
      canvas.height = Math.max(1, Math.floor(cellHeight));
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.imageSmoothingEnabled = false;
      for (let index = 0; index < (separate ? 1 : frameCount); index += 1) {
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image.source ?? image, index % cols * cellWidth, Math.floor(index / cols) * cellHeight,
          cellWidth, cellHeight, 0, 0, canvas.width, canvas.height);
        frames.push({ pixels: context.getImageData(0, 0, canvas.width, canvas.height), preview: canvas.toDataURL("image/png") });
      }
    } finally {
      image.close();
    }
  }
  return frames;
}
