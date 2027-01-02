import fs from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
const { query, regex, caseSensitive, offset = 0, contextLines = 0, maxResults = 80, paths, root } = workerData;
const escapeRegExp = (value) => String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pattern = new RegExp(regex ? query : escapeRegExp(query), caseSensitive ? "" : "i");
const ctxCount = Math.min(5, Math.max(0, Number.isInteger(contextLines) ? contextLines : 0));
const limit = Math.min(120, Math.max(1, Number.isInteger(maxResults) ? maxResults : 80));
const results = [];
let count = 0;
outer: for (const file of paths) {
  const lines = fs.readFileSync(path.join(root,file), "utf8").split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const found = pattern.exec(line);
    if (!found || count++ < offset) continue;
    if (results.length >= limit) break outer;
    const start = Math.max(0,found.index - 80);
    const hit = { file, line: i+1, text: line.slice(start,start+320) };
    if (ctxCount > 0) {
      const from = Math.max(0, i - ctxCount);
      const to = Math.min(lines.length - 1, i + ctxCount);
      const excerpt = [];
      for (let idx = from; idx <= to; idx++) {
        const prefix = idx === i ? ">" : " ";
        excerpt.push(`${prefix}${idx + 1}: ${lines[idx].slice(0, 240)}`);
      }
      hit.context = excerpt.join("\n");
    }
    results.push(hit);
  }
}
parentPort.postMessage({ results, more: count > offset + results.length });
