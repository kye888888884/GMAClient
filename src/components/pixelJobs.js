export async function pixelRequest(baseUrl, apiKey, path, { body, signal } = {}) {
  const localJobRequest = path.startsWith("/api/jobs");
  const targetPath = localJobRequest ? path.replace("/api/jobs", "/local/ai/jobs") : `${baseUrl}${path}`;
  const response = await fetch(targetPath, {
    signal,
    credentials: "include",
    headers: { ...(localJobRequest ? {} : { "x-api-key": apiKey }), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `요청 실패 (${response.status})`);
  return data;
}

export function submitPixelJob(baseUrl, apiKey, prompt, options, signal) {
  return pixelRequest(baseUrl, apiKey, "/api/jobs", { body: { type: "pixel", prompt, options }, signal });
}

export async function fetchImageCredits(signal) {
  const response = await fetch("/ai/credits", {
    cache: "no-store",
    credentials: "include",
    signal
  });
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

export async function sliceGeneratedFrames(result, { baseUrl, apiKey, frameCount, width, height, signal }) {
  async function load(value) {
    const source = typeof value === "string" ? value
      : value.imageUrl ?? (value.base64 && `data:image/png;base64,${value.base64.replace(/^data:image\/[^;]+;base64,/, "")}`);
    if (!source) throw new Error("응답에 생성 이미지가 없습니다.");
    const url = /^[a-z]+:|^\//i.test(source) ? source : `data:image/png;base64,${source}`;
    const base = new URL(`${baseUrl}/`, window.location.href);
    const absolute = new URL(url, base);
    const headers = absolute.origin === base.origin ? { "x-api-key": apiKey } : undefined;
    const response = await fetch(absolute, { headers, signal });
    if (!response.ok) throw new Error("생성 이미지를 불러오지 못했습니다.");
    return createImageBitmap(await response.blob());
  }
  const separate = Array.isArray(result.frames) && result.frames.length > 0;
  const sources = separate ? result.frames : [result.imageUrl ?? (result.base64 ? { base64: result.base64 } : result.resultUrl)];
  const frames = [];
  for (const source of sources) {
    if (!source) throw new Error("응답에 생성 이미지가 없습니다.");
    const image = await load(source);
    try {
      const { cols, rows } = separate ? { cols: 1, rows: 1 } : sheetGrid(image.width, image.height, frameCount, width, height);
      if (image.width < cols || image.height < rows) throw new Error("프레임을 나누기에 이미지가 너무 작습니다.");
      const canvas = document.createElement("canvas");
      const cellWidth = image.width / cols;
      const cellHeight = image.height / rows;
      canvas.width = Math.floor(cellWidth);
      canvas.height = Math.floor(cellHeight);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.imageSmoothingEnabled = false;
      for (let index = 0; index < (separate ? 1 : frameCount); index += 1) {
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, index % cols * cellWidth, Math.floor(index / cols) * cellHeight,
          cellWidth, cellHeight, 0, 0, canvas.width, canvas.height);
        frames.push({ pixels: context.getImageData(0, 0, canvas.width, canvas.height), preview: canvas.toDataURL("image/png") });
      }
    } finally {
      image.close();
    }
  }
  return frames;
}
