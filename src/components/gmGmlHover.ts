import { hoverTooltip, type Tooltip } from "@codemirror/view";
import type { EditorView } from "@codemirror/view";
import type { Text } from "@codemirror/state";
import {
  constantSet,
  functionMap as builtinFunctionMap,
  variableMap as builtinVariableMap
} from "../utils/gmlSpecStore";
import {
  assetMap,
  functionMap as projectFunctionMap,
  memberMap as projectMemberMap,
  objects as projectObjectMap,
  objectMetadataMap,
  enumMap,
  macroMap,
  builtinInstanceMembers,
  builtinStructMembers,
  type ProjectMemberSymbol,
  type ProjectFunctionSymbol
} from "../utils/gmlProjectSymbolsStore";

type HoverCard = {
  kind: string;
  signature: string;
  description?: string;
  params?: Array<{ name: string; type?: string; optional?: boolean; description?: string }>;
  source: string;
};

function escapeText(value: unknown) {
  return String(value ?? "");
}

function createHoverDom(card: HoverCard) {
  const dom = document.createElement("div");
  dom.className = "gm-gml-hover-card";

  const header = document.createElement("div");
  header.className = "gm-gml-hover-header";
  const kind = document.createElement("span");
  kind.className = "gm-gml-hover-kind";
  kind.textContent = card.kind;
  const signature = document.createElement("code");
  signature.className = "gm-gml-hover-signature";
  signature.textContent = card.signature;
  header.append(kind, signature);
  dom.append(header);

  if (card.description) {
    const description = document.createElement("div");
    description.className = "gm-gml-hover-description";
    description.textContent = card.description;
    dom.append(description);
  }

  if (card.params?.length) {
    const params = document.createElement("div");
    params.className = "gm-gml-hover-params";
    for (const param of card.params) {
      const row = document.createElement("div");
      row.className = "gm-gml-hover-param";
      const name = document.createElement("strong");
      name.textContent = `@param ${param.name}`;
      row.append(name);
      if (param.optional) {
        const optional = document.createElement("span");
        optional.className = "gm-gml-hover-param-optional";
        optional.textContent = "optional";
        row.append(optional);
      }
      if (param.type) {
        const type = document.createElement("span");
        type.className = "gm-gml-hover-param-type";
        type.textContent = param.type;
        row.append(type);
      }
      if (param.description) {
        const description = document.createElement("span");
        description.className = "gm-gml-hover-param-description";
        description.textContent = param.description;
        row.append(description);
      }
      params.append(row);
    }
    dom.append(params);
  }

  const footer = document.createElement("div");
  footer.className = "gm-gml-hover-footer";
  footer.textContent = card.source;
  dom.append(footer);
  return dom;
}

function isCommentOrString(doc: Text, pos: number) {
  const text = doc.sliceString(0, pos);
  let quote: "'" | '"' | null = null;
  let blockComment = false;
  let lineComment = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const next = text[index + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        index++;
      }
      continue;
    }
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      index++;
    } else if (char === "/" && next === "*") {
      blockComment = true;
      index++;
    } else if (char === "'" || char === '"') {
      quote = char;
    }
  }
  return Boolean(lineComment || blockComment || quote);
}

function getIdentifierAt(doc: Text, pos: number) {
  let from = pos;
  let to = pos;
  const text = doc.toString();
  while (from > 0 && /[A-Za-z0-9_]/.test(text[from - 1])) from--;
  while (to < text.length && /[A-Za-z0-9_]/.test(text[to])) to++;
  if (from === to) return null;
  const value = text.slice(from, to);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return null;
  return { from, to, value };
}

function parseLocalDeclarations(doc: Text) {
  const source = doc.toString();
  const declarations = new Map<string, HoverCard>();
  for (const match of source.matchAll(/((?:\/\/\/[^\n]*\n)+)?\s*(?:(static)\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)(?:\s*:\s*([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\))?\s*\{/gm)) {
    const name = match[3];
    const comment = match[1] || "";
    const paramsText = match[4] || "";
    const parentName = match[5] || undefined;
    const params = paramsText.split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
      const optionalMatch = part.match(/^(.+?)\s*=\s*(.+)$/);
      const name = (optionalMatch?.[1] || part).replace(/^\s*(?:var\s+)?/, "").trim();
      return { name, optional: Boolean(optionalMatch), description: undefined as string | undefined };
    });
    const descriptionMatch = comment.match(/@description\s+([^\n]+)/i);
    const returnMatch = comment.match(/@(?:return|returns)\s*(?:\{([^}]+)\})?/i);
    const description = descriptionMatch?.[1]?.replace(/^\s*\/\/\/\s*/, "").trim();
    const returnType = returnMatch?.[1]?.trim();
    for (const param of params) {
      const paramMatch = comment.match(new RegExp(`@param(?:\\\\{[^}]+\\\\})?\\\\s+(?:\\\\[${param.name}\\\\]|${param.name})\\\\s*(?:-\\\\s*)?([^\\\\n]*)`, "i"));
      if (paramMatch?.[1]) param.description = paramMatch[1].replace(/^\s*\/\/\/\s*/, "").trim();
    }
    const signature = `${name}(${params.map((param) => param.optional ? `[${param.name}]` : param.name).join(", ")})`;
    declarations.set(name, {
      kind: parentName ? "(constructor)" : "(function)",
      signature: `${signature}${returnType ? ` -> ${returnType}` : ""}`,
      description,
      params,
      source: "当前文档"
    });
  }

  for (const match of source.matchAll(/((?:\/\/\/[^\n]*\n)+)?\s*(?:static\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*function\s*\(([^)]*)\)/gm)) {
    const name = match[2];
    if (declarations.has(name)) continue;
    const comment = match[1] || "";
    const params = (match[3] || "").split(",").map((part) => part.trim()).filter(Boolean).map((part) => ({
      name: part.replace(/^var\s+/, "").replace(/\s*=.*$/, "").trim(),
      optional: part.includes("="),
      description: undefined as string | undefined
    }));
    const descriptionMatch = comment.match(/@description\s+([^\n]+)/i);
    const returnMatch = comment.match(/@(?:return|returns)\s*(?:\{([^}]+)\})?/i);
    declarations.set(name, {
      kind: "(function)",
      signature: `${name}(${params.map((param) => param.optional ? `[${param.name}]` : param.name).join(", ")})${returnMatch?.[1] ? ` -> ${returnMatch[1]}` : ""}`,
      description: descriptionMatch?.[1]?.replace(/^\s*\/\/\/\s*/, "").trim(),
      params,
      source: "当前文档"
    });
  }
  return declarations;
}

function inferObjectName(doc: Text, identifier: string) {
  const source = doc.toString();
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const newMatch = source.match(new RegExp(`(?:var\\s+)?${escaped}\\s*=\\s*new\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*\\(`));
  if (newMatch?.[1]) return { kind: "struct", name: newMatch[1] };

  for (const match of source.matchAll(new RegExp(`(?:var\\s+)?${escaped}\\s*=\\s*instance_create_(depth|layer)\\([^;]*?([A-Za-z_][A-Za-z0-9_]*)\\s*(?:,|\\))`, "g"))) {
    if (match[2]) return { kind: "object", name: match[2] };
  }

  const assignmentRegex = new RegExp(`(?:var\\s+)?${escaped}\\s*=\\s*([^;\\n]+)`, "g");
  for (const match of source.matchAll(assignmentRegex)) {
    const call = match[1].match(/instance_create_(?:depth|layer)\s*\([^)]*?,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/);
    if (call?.[1]) return { kind: "object", name: call[1] };
  }

  if (projectObjectMap.has(identifier)) return { kind: "object", name: identifier };
  return null;
}

function memberCard(name: string, member: ProjectMemberSymbol, source: string): HoverCard {
  const params = member.params?.map((param) => ({
    name: param.name,
    type: param.type,
    optional: param.optional,
    description: param.description
  }));
  const signature = member.signature
    ? `${name}${member.signature}`
    : `${name}${member.type ? ` : ${member.type}` : ""}`;
  return {
    kind: member.kind === "method" || member.isMethod ? "(method)" : member.kind === "enumMember" ? "(enum member)" : "(property)",
    signature,
    description: member.description,
    params,
    source
  };
}

function getMemberFromName(name: string, base: string): ProjectMemberSymbol | null {
  if (base === "global") {
    return projectMemberMap.get("global")?.find((member) => member.name === name) || null;
  }
  if (projectMemberMap.has(base)) {
    const member = projectMemberMap.get(base)?.find((item) => item.name === name);
    if (member) return member;
  }
  if (enumMap.has(base)) {
    const member = projectMemberMap.get(base)?.find((item) => item.name === name);
    if (member) return member;
  }
  if (projectObjectMap.has(base)) {
    const member = projectObjectMap.get(base)?.find((item) => item.name === name);
    if (member) return member;
  }
  const builtinMember = builtinInstanceMembers.get(name);
  if (builtinMember) return builtinMember;
  return null;
}

function inferAndGetMember(doc: Text, base: string, memberName: string): HoverCard | null {
  if (base === "global") {
    const member = projectMemberMap.get("global")?.find((item) => item.name === memberName);
    if (member) return memberCard(memberName, member, "프로젝트 전역");
  }
  if (projectMemberMap.has(base) || enumMap.has(base)) {
    const member = projectMemberMap.get(base)?.find((item) => item.name === memberName);
    if (member) return memberCard(memberName, member, enumMap.has(base) ? "프로젝트 enum" : "프로젝트 구조체");
  }

  const inferred = inferObjectName(doc, base);
  if (inferred?.kind === "struct") {
    const member = projectMemberMap.get(inferred.name)?.find((item) => item.name === memberName);
    if (member) return memberCard(memberName, member, `생성자 ${inferred.name}`);
  }
  if (inferred?.kind === "object") {
    const member = projectObjectMap.get(inferred.name)?.find((item) => item.name === memberName)
      || builtinInstanceMembers.get(memberName);
    if (member) return memberCard(memberName, member, `오브젝트 ${inferred.name}`);
  }

  if (projectObjectMap.has(base)) {
    const member = projectObjectMap.get(base)?.find((item) => item.name === memberName)
      || builtinInstanceMembers.get(memberName);
    if (member) return memberCard(memberName, member, `오브젝트 ${base}`);
  }

  const builtinMember = builtinInstanceMembers.get(memberName);
  if (builtinMember) return memberCard(memberName, builtinMember, "GameMaker 내장 인스턴스");
  for (const [structName, members] of builtinStructMembers) {
    if (!structName.startsWith("Struct.") && structName !== base) continue;
    const member = members.find((item) => item.name === memberName);
    if (member) return memberCard(memberName, member, `내장 구조체 ${structName.replace(/^Struct\./, "")}`);
  }
  return null;
}

function projectFunctionCard(symbol: ProjectFunctionSymbol): HoverCard {
  const params = symbol.params?.map((param) => ({
    name: param.name,
    type: param.type,
    optional: param.optional,
    description: param.description
  }));
  const memberSummary = symbol.members?.slice(0, 6).map((member) => member.name).join(", ");
  const descriptionParts = [symbol.description, memberSummary ? `멤버: ${memberSummary}` : "", symbol.parentName ? `상속: ${symbol.parentName}` : ""].filter(Boolean);
  return {
    kind: symbol.isConstructor ? "(constructor)" : "(function)",
    signature: `${symbol.name}${symbol.signature || "()"}${symbol.returnType ? ` -> ${symbol.returnType}` : ""}`,
    description: descriptionParts.join("\n"),
    params,
    source: symbol.sourceScript ? `정의: Scripts/${symbol.sourceScript}.gml` : "프로젝트 심볼"
  };
}

function builtinFunctionCard(name: string) {
  const spec = builtinFunctionMap.get(name);
  if (!spec) return null;
  const params = (spec.params || []).map((param) => ({
    name: param.name,
    type: param.type,
    optional: param.optional,
    description: param.description
  }));
  return {
    kind: "(function)",
    signature: `${name}${spec.signature || "(...)"}${spec.returnType ? ` -> ${spec.returnType}` : ""}`,
    description: spec.description,
    params,
    source: "출처: GameMaker 내장"
  } satisfies HoverCard;
}

export function createGmlHoverExtension() {
  return hoverTooltip((view, pos) => {
    if (isCommentOrString(view.state.doc, pos)) return null;
    const token = getIdentifierAt(view.state.doc, pos);
    if (!token) return null;
    const source = view.state.doc.toString();
    const before = source.slice(0, token.from);

    let card: HoverCard | null = null;
    if (/\.\s*$/.test(before)) {
      const dotBase = before.slice(0, before.length - 1).match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/)?.[1];
      if (dotBase) card = inferAndGetMember(view.state.doc, dotBase, token.value);
    } else {
      const localCard = parseLocalDeclarations(view.state.doc).get(token.value);
      if (localCard) card = localCard;
    }

    if (!card) {
      const projectSymbol = projectFunctionMap.get(token.value);
      if (projectSymbol) card = projectFunctionCard(projectSymbol);
    }
    if (!card && macroMap.has(token.value)) {
      const macro = macroMap.get(token.value);
      card = {
        kind: "(macro)",
        signature: `#macro ${token.value}${macro?.detail ? ` = ${macro.detail}` : ""}`,
        description: undefined,
        source: macro?.sourceScript ? `출처: Scripts/${macro.sourceScript}.gml` : "출처: 프로젝트 매크로"
      };
    }
    if (!card && enumMap.has(token.value)) {
      const enumSymbol = enumMap.get(token.value);
      const members = enumSymbol?.members?.slice(0, 12).join(", ");
      card = {
        kind: "(enum)",
        signature: `enum ${token.value}`,
        description: members ? `멤버: ${members}` : undefined,
        source: enumSymbol?.sourceScript ? `출처: Scripts/${enumSymbol.sourceScript}.gml` : "출처: 프로젝트 enum"
      };
    }
    if (!card) {
      const asset = assetMap.get(token.value);
      if (asset) {
        const objectMeta = asset.kind === "object" ? objectMetadataMap.get(token.value) : undefined;
        const members = objectMeta?.members?.slice(0, 8).map((member) => member.name).join(", ");
        card = {
          kind: `(${asset.kind})`,
          signature: `${asset.detail} ${token.value}`,
          description: [
            objectMeta?.parentObject ? `부모 오브젝트: ${objectMeta.parentObject}` : "",
            members ? `정의 멤버: ${members}` : ""
          ].filter(Boolean).join("\n") || undefined,
          source: asset.folder ? `출처: ${asset.folder}` : "출처: 프로젝트 리소스"
        };
      }
    }
    if (!card) card = builtinFunctionCard(token.value);
    if (!card && builtinVariableMap.has(token.value)) {
      const variable = builtinVariableMap.get(token.value);
      card = {
        kind: "(property)",
        signature: `${token.value} : ${variable?.type || "Any"}`,
        description: variable?.description,
        source: "출처: GameMaker 내장 변수"
      };
    }
    if (!card && constantSet.has(token.value)) {
      card = {
        kind: "(constant)",
        signature: token.value,
        source: "출처: GameMaker 내장 상수"
      };
    }
    if (!card) return null;

    return {
      pos: token.from,
      end: token.to,
      above: true,
      create: () => ({ dom: createHoverDom(card as HoverCard) })
    } satisfies Tooltip;
  }, { hoverTime: 300 });
}
