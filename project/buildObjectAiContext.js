import fs from "node:fs";
import path from "node:path";
import { sortGmObjectEvents, mapGmObjectEvent } from "./gmObjectEvents.js";
import { parseGmJson } from "./gmYySchema.js";

const SIBLING_EVENT_CHAR_LIMIT = 6000;
const PARENT_EVENT_CHAR_LIMIT = 2500;

function normalizeObjectReference(reference) {
  if (!reference || typeof reference !== "object") return null;
  return typeof reference.name === "string" && reference.name
    ? { name: reference.name, path: typeof reference.path === "string" ? reference.path : null }
    : null;
}

function booleanSummary(metadata, key) {
  return metadata[key] === true ? "true" : "false";
}

function truncateAtEventBoundary(text, limit) {
  if (text.length <= limit) return text;
  if (limit <= 80) return `${text.slice(0, Math.max(0, limit - 17))}\n// [truncated]`;
  return `${text.slice(0, limit - 17)}\n// [truncated]`;
}

function siblingPriority(event) {
  const type = Number(event.eventType);
  if (type === 0) return 0;
  if (type === 3) return 1;
  if (type === 8) return 2;
  if (type === 12) return 3;
  return 4;
}

export function buildObjectAiContext({
  projectRoot,
  objectContext,
  gmlSymbols = null,
  attachedFiles = [],
  includeAllEvents = false
}) {
  if (!projectRoot || !objectContext?.objectName) {
    throw new Error("projectRoot and objectContext.objectName are required");
  }

  const objectName = String(objectContext.objectName).replace(/[^A-Za-z0-9_-]/g, "");
  const eventFileName = String(objectContext.eventFileName || "");
  const objectDirectory = path.join(projectRoot, "objects", objectName);
  const yyPath = path.join(objectDirectory, `${objectName}.yy`);
  if (!fs.existsSync(yyPath)) throw new Error(`Object "${objectName}" not found`);

  const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
  const spriteName = normalizeObjectReference(metadata.spriteId)?.name || null;
  const spriteMaskName = normalizeObjectReference(metadata.spriteMaskId)?.name || null;
  const parentObjectName = normalizeObjectReference(metadata.parentObjectId)?.name || null;
  const rawEvents = Array.isArray(metadata.eventList) ? metadata.eventList : [];
  const sortedEvents = sortGmObjectEvents(rawEvents);
  const eventSummaries = sortedEvents.map((event) => {
    const mapped = mapGmObjectEvent({
      eventType: event.eventType,
      eventNum: event.eventNum,
      collisionObjectId: event.collisionObjectId
    });
    return `${mapped.label}: ${mapped.fileName}`;
  });

  const lines = [
    "OBJECT CONTEXT:",
    `Object: ${metadata.name || metadata["%Name"] || objectName}`,
    `Editing event: ${objectContext.eventLabel || eventFileName} (${eventFileName})`,
    `spriteName: ${spriteName || "(none)"}`,
    `spriteMaskName: ${spriteMaskName || "(same as sprite/none)"}`,
    `parentObjectName: ${parentObjectName || "(none)"}`,
    `visible: ${booleanSummary(metadata, "visible")}`,
    `solid: ${booleanSummary(metadata, "solid")}`,
    `persistent: ${booleanSummary(metadata, "persistent")}`,
    `physicsObject: ${booleanSummary(metadata, "physicsObject")}`,
    "Current object eventList:",
    eventSummaries.length ? eventSummaries.map((entry) => `- ${entry}`).join("\n") : "- (none)"
  ];

  let siblingBudget = SIBLING_EVENT_CHAR_LIMIT;
  const siblingEvents = sortedEvents
    .map((event) => {
      const mapped = mapGmObjectEvent({
        eventType: event.eventType,
        eventNum: event.eventNum,
        collisionObjectId: event.collisionObjectId
      });
      return { event, mapped };
    })
    .filter(({ mapped }) => mapped.fileName !== eventFileName)
    .sort((left, right) => {
      const priorityOrder = siblingPriority(left.event) - siblingPriority(right.event);
      if (priorityOrder !== 0) return priorityOrder;
      return 0;
    });

  if (siblingEvents.length) {
    lines.push("", "SIBLING EVENT CODE (read-only):");
    for (const { event, mapped } of siblingEvents) {
      if (siblingBudget <= 0) break;
      const codePath = path.join(objectDirectory, mapped.fileName);
      if (!fs.existsSync(codePath)) continue;
      const code = fs.readFileSync(codePath, "utf8");
      const header = `[${mapped.label} — ${mapped.fileName}]\n`;
      if (header.length + code.length <= siblingBudget) {
        lines.push(header + code);
        siblingBudget -= header.length + code.length;
      } else if (siblingBudget > header.length + 80) {
        const available = siblingBudget - header.length;
        lines.push(header + truncateAtEventBoundary(code, available));
        siblingBudget = 0;
      } else {
        lines.push(`[${mapped.fileName}: omitted due to context limit]`);
        siblingBudget -= 70;
      }

      if (includeAllEvents) {
        lines.push("", "ALL OBJECT EVENT CODE (complete current object context):");
        let allEventBudget = 12000;
        for (const event of sortedEvents) {
          if (allEventBudget <= 0) break;
          const mapped = mapGmObjectEvent({
            eventType: event.eventType,
            eventNum: event.eventNum,
            collisionObjectId: event.collisionObjectId
          });
          const codePath = path.join(objectDirectory, mapped.fileName);
          if (!fs.existsSync(codePath)) continue;
          const code = fs.readFileSync(codePath, "utf8");
          const header = `[${mapped.label} — ${mapped.fileName}]\n`;
          if (header.length + code.length <= allEventBudget) {
            lines.push(header + code);
            allEventBudget -= header.length + code.length;
          } else if (allEventBudget > header.length + 80) {
            lines.push(header + truncateAtEventBoundary(code, allEventBudget - header.length));
            allEventBudget = 0;
          }
        }
      }

      if (Array.isArray(attachedFiles) && attachedFiles.length) {
        lines.push("", "ATTACHED REFERENCE FILES:");
        let attachmentBudget = 6000;
        for (const attachment of attachedFiles.slice(0, 20)) {
          if (attachmentBudget <= 0) break;
          const type = String(attachment.type || "");
          const name = String(attachment.name || "").replace(/[^A-Za-z0-9_-]/g, "");
          if (!name) continue;
          let attachmentPath = null;
          let code = "";
          if (type === "script") {
            attachmentPath = path.join(projectRoot, "scripts", name, `${name}.gml`);
          } else if (type === "object") {
            const objectDirectoryPath = path.join(projectRoot, "objects", name);
            const yyPath = path.join(objectDirectoryPath, `${name}.yy`);
            if (fs.existsSync(yyPath)) {
              code = fs.readFileSync(yyPath, "utf8").slice(0, 2400);
            }
          } else if (type === "sprite" || type === "sound") {
            code = `[${type} asset: ${name}]`;
          }
          if (type === "script" && attachmentPath && fs.existsSync(attachmentPath)) {
            code = fs.readFileSync(attachmentPath, "utf8");
          }
          if (!code) continue;
          const header = `[Attachment ${type}: ${name}]\n`;
          if (header.length + code.length <= attachmentBudget) {
            lines.push(header + code);
            attachmentBudget -= header.length + code.length;
          } else {
            lines.push(header + truncateAtEventBoundary(code, attachmentBudget - header.length));
            attachmentBudget = 0;
          }
        }
      }
    }
  }

  if (parentObjectName) {
    const parentDirectory = path.join(projectRoot, "objects", parentObjectName);
    const parentFiles = [];
    const parentCreate = path.join(parentDirectory, "Create_0.gml");
    if (fs.existsSync(parentCreate)) parentFiles.push({ label: "Parent Create", fileName: "Create_0.gml", filePath: parentCreate });
    if (eventFileName !== "Create_0.gml") {
      const sameEvent = path.join(parentDirectory, eventFileName);
      if (fs.existsSync(sameEvent)) parentFiles.push({ label: "Parent same event", fileName: eventFileName, filePath: sameEvent });
    }

    if (parentFiles.length) {
      let parentBudget = PARENT_EVENT_CHAR_LIMIT;
      lines.push("", `PARENT OBJECT CONTEXT: ${parentObjectName}`);
      for (const parentFile of parentFiles) {
        if (parentBudget <= 0) break;
        const code = fs.readFileSync(parentFile.filePath, "utf8");
        const header = `[${parentFile.label} — ${parentFile.fileName}]\n`;
        if (header.length + code.length <= parentBudget) {
          lines.push(header + code);
          parentBudget -= header.length + code.length;
        } else {
          const available = parentBudget - header.length;
          if (available > 80) lines.push(header + truncateAtEventBoundary(code, available));
          else lines.push(`[${parentFile.fileName}: omitted due to parent context limit]`);
          parentBudget = 0;
        }
      }
      if (parentFiles.some((entry) => entry.fileName === eventFileName)) {
        lines.push("Hint: the parent has the same event, so preserve/call event_inherited() when appropriate.");
      }
    }
  }

  if (Number(objectContext.eventType) === 4 && objectContext.collisionObjectName) {
    const collisionName = String(objectContext.collisionObjectName);
    const members = Array.isArray(gmlSymbols?.objects?.[collisionName])
      ? gmlSymbols.objects[collisionName]
      : [];
    const memberNames = members
      .slice(0, 80)
      .map((member) => {
        if (typeof member === "string") return member;
        if (member?.signature) return member.signature;
        if (member?.name) return member.isMethod ? `${member.name}()` : member.name;
        return "";
      })
      .filter(Boolean);
    lines.push(
      "",
      `OTHER COLLISION MEMBER CONTEXT: collision target ${collisionName}`,
      memberNames.length
        ? `"other" instance (${collisionName}) members: ${memberNames.join(", ")}`
        : `"other" instance (${collisionName}) members: (none extracted)`
    );
  }

  return lines.join("\n");
}
