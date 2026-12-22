import fs from "node:fs";
import path from "node:path";

function findProjectYyp(projectRoot) {
  const configured = process.env.GM_PROJECT_PATH?.trim();
  if (configured && fs.existsSync(configured)) {
    if (fs.statSync(configured).isFile() && configured.toLowerCase().endsWith(".yyp")) {
      return path.resolve(configured);
    }
    const match = fs.readdirSync(configured).find((name) => name.toLowerCase().endsWith(".yyp"));
    if (match) return path.resolve(path.join(configured, match));
  }
  const names = fs.readdirSync(projectRoot).filter((name) => name.toLowerCase().endsWith(".yyp"));
  return names.length ? path.join(projectRoot, names[0]) : null;
}

function isObjectRegisteredInYyp(projectRoot, objectName, yypPath = findProjectYyp(projectRoot)) {
  if (!yypPath) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(yypPath, "utf8").replace(/,\s*([}\]])/g, "$1"));
    const expectedPath = `objects/${objectName}/${objectName}.yy`;
    return (Array.isArray(parsed.resources) ? parsed.resources : []).some((entry) =>
      String(entry.id?.name || "") === objectName ||
      String(entry.id?.path || "") === expectedPath
    );
  } catch {
    return false;
  }
}

function levenshteinDistance(left, right) {
  const a = String(left || "").toLowerCase();
  const b = String(right || "").toLowerCase();
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return previous[b.length];
}

function partialScore(query, candidate) {
  const foldedQuery = query.toLowerCase();
  const foldedCandidate = candidate.toLowerCase();
  if (foldedCandidate.includes(foldedQuery) || foldedQuery.includes(foldedCandidate)) return 0;
  const splitTokens = (value) => String(value || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((token) => token.length >= 2);
  const queryTokens = splitTokens(query).filter((token) => token !== "obj");
  if (queryTokens.some((token) => foldedCandidate.includes(token))) return 0;
  const tokens = foldedQuery
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((token) => token.length >= 2);
  if (tokens.some((token) => foldedCandidate.includes(token))) return 1;
  const minLength = Math.min(6, foldedQuery.length);
  let longestPrefix = 0;
  for (let index = 0; index < minLength; index += 1) {
    if (foldedQuery[index] !== foldedCandidate[index]) break;
    longestPrefix += 1;
  }
  return longestPrefix > 0 ? 1 : 2;
}

export function findSimilarObjectNames(objectName, availableObjects, limit = 5) {
  return availableObjects
    .map((name) => {
      const distance = levenshteinDistance(objectName, name);
      const partial = partialScore(objectName, name);
      return { name, distance, partial };
    })
    .sort((left, right) =>
      left.partial - right.partial ||
      left.distance - right.distance ||
      left.name.localeCompare(right.name)
    )
    .slice(0, limit)
    .map((item) => item.name);
}

export function executeGetObjectInfo({ objectName, projectRoot, yypPath, toRelative }) {
  const requestedName = String(objectName || "").trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(requestedName) || requestedName === "." || requestedName === "..") {
    return { ok: false, error: `Invalid object name: ${requestedName}`, hint: "유효한 오브젝트 이름을 확인하세요." };
  }
  const objectsRoot = path.join(projectRoot, "objects");
  const availableObjects = fs.existsSync(objectsRoot)
    ? fs.readdirSync(objectsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((left, right) => left.localeCompare(right))
    : [];
  const foldedName = requestedName.toLowerCase();
  const actualFolderName = availableObjects.find((name) => name.toLowerCase() === foldedName);
  if (!actualFolderName) {
    const similar = findSimilarObjectNames(requestedName, availableObjects, 5);
    return {
      ok: false,
      error: `Object not found: ${requestedName}`,
      hint: `유사한 이름: ${similar.join(", ") || "없음"}`
    };
  }

  const objectDirectory = path.join(objectsRoot, actualFolderName);
  const yyEntries = fs.readdirSync(objectDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".yy"));
  const exactYy = yyEntries.find((entry) => entry.name.toLowerCase() === `${actualFolderName.toLowerCase()}.yy`);
  const yypFallback = yyEntries.find((entry) => entry.name.toLowerCase() === `${requestedName.toLowerCase()}.yy`);
  const yyEntry = exactYy || yypFallback || yyEntries[0];
  if (!yyEntry) {
    return {
      ok: false,
      error: `Object metadata not found: ${requestedName}`,
      hint: `objects/${actualFolderName}/ 폴더는 있지만 .yy 메타데이터를 찾을 수 없습니다.`
    };
  }

  const yyPath = path.join(objectDirectory, yyEntry.name);
  try {
    const yyText = fs.readFileSync(yyPath, "utf8").replace(/,\s*([}\]])/g, "$1");
    const object = JSON.parse(yyText);
    const eventFiles = fs.readdirSync(objectDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".gml"))
      .map((entry) => typeof toRelative === "function"
        ? toRelative(path.join(objectDirectory, entry.name))
        : path.relative(projectRoot, path.join(objectDirectory, entry.name)).replace(/\\/g, "/"))
      .sort();
    const parent = object.parentObjectId && typeof object.parentObjectId === "object"
      ? (object.parentObjectId.name || null)
      : null;
    const sprite = object.spriteId && typeof object.spriteId === "object"
      ? (object.spriteId.name || null)
      : null;
    const objectNameForRegistration = String(object["%Name"] || object.name || actualFolderName);
    const registeredInYyp = isObjectRegisteredInYyp(projectRoot, objectNameForRegistration, yypPath);
    return {
      ok: true,
      objectName: objectNameForRegistration,
      resolvedFolder: actualFolderName,
      metadataPath: typeof toRelative === "function"
        ? toRelative(yyPath)
        : path.relative(projectRoot, yyPath).replace(/\\/g, "/"),
      parentObject: parent,
      sprite,
      visible: object.visible !== false,
      solid: object.solid === true,
      persistent: object.persistent === true,
      eventFiles,
      registeredInYyp,
      ...(registeredInYyp ? {} : {
        warning: "디스크에는 존재하지만 .yyp에 미등록된 리소스입니다. upsert_object_event 또는 upsert_object 실행 시 자동 복구됩니다."
      })
    };
  } catch (error) {
    return {
      ok: false,
      error: `Failed to parse object: ${requestedName}`,
      hint: "read_file로 실제 .yy 포맷을 확인하세요.",
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}
