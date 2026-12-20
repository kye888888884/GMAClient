import fs from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
const { query, regex, caseSensitive, offset = 0, paths, root } = workerData;
const pattern = new RegExp(regex ? query : RegExp.escape(query), caseSensitive ? "" : "i");
const results = [];
let count = 0;
outer: for (const file of paths) {
  const lines = fs.readFileSync(path.join(root,file), "utf8").split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const found = pattern.exec(line);
    if (!found || count++ < offset) continue;
    if (results.length >= 80) break outer;
    const start = Math.max(0,found.index - 80);
    results.push({ file, line: i+1, text: line.slice(start,start+320) });
  }
}
parentPort.postMessage({ results, more: count > offset + results.length });
