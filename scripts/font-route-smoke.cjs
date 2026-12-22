const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

async function main() {
  const clientRoot = path.resolve(__dirname, "..");
  const projectRoot = path.resolve(clientRoot, "..");
  const sourceYyp = fs.readdirSync(projectRoot).find((name) => name.endsWith(".yyp"));
  if (!sourceYyp) throw new Error("Source .yyp project not found");

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-font-route-smoke-"));
  const tempYyp = path.join(tempRoot, "FontSmoke.yyp");
  fs.copyFileSync(path.join(projectRoot, sourceYyp), tempYyp);
  const sourceOrder = path.join(projectRoot, sourceYyp.replace(/\.yyp$/i, ".resource_order"));
  if (fs.existsSync(sourceOrder)) {
    fs.copyFileSync(sourceOrder, path.join(tempRoot, "FontSmoke.resource_order"));
  }

  const server = spawn(process.execPath, [path.join(clientRoot, "localServer.js")], {
    cwd: clientRoot,
    env: {
      ...process.env,
      GM_PROJECT_PATH: tempYyp,
      PORT: "4999"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let serverLogs = "";
  server.stdout.on("data", (chunk) => { serverLogs += chunk.toString(); });
  server.stderr.on("data", (chunk) => { serverLogs += chunk.toString(); });

  try {
    const baseUrl = "http://127.0.0.1:4999";
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        const response = await fetch(`${baseUrl}/local/fonts`);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {}
    }
    if (!ready) throw new Error(`Font route server did not start:\\n${serverLogs}`);

    const systemListResponse = await fetch(`${baseUrl}/local/fonts/system-list`);
    const systemList = await systemListResponse.json();
    if (!systemListResponse.ok) throw new Error(systemList.error || "System font scan failed");
    if (!Array.isArray(systemList.items) || systemList.items.length < 1) {
      throw new Error("System font scan returned no .ttf/.otf files");
    }
    if (systemList.items.some((item) => Object.hasOwn(item, "absolutePath"))) {
      throw new Error("System font list exposed an absolutePath field");
    }

    const invalidSystemFileResponse = await fetch(`${baseUrl}/local/fonts/system-file/invalid-or-unknown-font-id`);
    if (invalidSystemFileResponse.status !== 404) {
      throw new Error(`Invalid system font id was not safely rejected: ${invalidSystemFileResponse.status}`);
    }
    const systemFileResponse = await fetch(`${baseUrl}/local/fonts/system-file/${encodeURIComponent(systemList.items[0].id)}`);
    if (!systemFileResponse.ok) throw new Error("System font file stream failed");
    const systemFontContentType = systemFileResponse.headers.get("content-type");
    if (systemFontContentType !== "font/ttf" && systemFontContentType !== "font/otf") {
      throw new Error(`Unexpected system font Content-Type: ${systemFontContentType}`);
    }
    if (!String(systemFileResponse.headers.get("cache-control") || "").includes("public")) {
      throw new Error("System font file did not return public cache headers");
    }
    await systemFileResponse.arrayBuffer();

    const createResponse = await fetch(`${baseUrl}/local/fonts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "fRouteSmoke" })
    });
    const createData = await createResponse.json();
    if (!createResponse.ok) throw new Error(createData.error || "Font create failed");

    const invalidImportResponse = await fetch(`${baseUrl}/local/fonts/fRouteSmoke/import-system`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fontId: "invalid-or-unknown-font-id" })
    });
    if (![400, 404].includes(invalidImportResponse.status)) {
      throw new Error(`Invalid fontId was not safely rejected: ${invalidImportResponse.status}`);
    }

    const importResponse = await fetch(`${baseUrl}/local/fonts/fRouteSmoke/import-system`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fontId: systemList.items[0].id })
    });
    const importData = await importResponse.json();
    if (!importResponse.ok) throw new Error(importData.error || "System font import failed");
    if (!importData.ttfUrl || !importData.fontName) {
      throw new Error("System font import did not return fontName or ttfUrl");
    }
    if (!fs.existsSync(path.join(tempRoot, "fonts", "fRouteSmoke", importData.fileName))) {
      throw new Error("Imported system font file was not copied");
    }

    const yyPath = path.join(tempRoot, "fonts", "fRouteSmoke", "fRouteSmoke.yy");
    if (!fs.existsSync(yyPath)) throw new Error("Temporary font .yy was not created");
    const fontMetadata = JSON.parse(fs.readFileSync(yyPath, "utf8").replace(/,\s*([}\]])/g, "$1"));
    fontMetadata.glyphs = {
      "32": { character: 32, h: 20, offset: 0, shift: 8, w: 8, x: 1, y: 2 }
    };
    fontMetadata.kerningPairs = [{ first: 65, second: 86, amount: -1 }];
    fs.writeFileSync(yyPath, `${JSON.stringify(fontMetadata, null, 2)}\n`, "utf8");

    const putResponse = await fetch(`${baseUrl}/local/fonts/fRouteSmoke`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fontName: "Consolas",
        size: 24,
        bold: true,
        italic: false,
        antiAlias: 2,
        usesSDF: true,
        sdfSpread: 12,
        includeTTF: false,
        sampleText: "Route smoke sample",
        ranges: [
          { lower: 32, upper: 127 },
          { lower: 48, upper: 57 }
        ]
      })
    });
    const putData = await putResponse.json();
    if (!putResponse.ok) throw new Error(putData.error || "Font update failed");

    const updated = JSON.parse(fs.readFileSync(yyPath, "utf8").replace(/,\s*([}\]])/g, "$1"));
    if (!updated.glyphs?.["32"] || updated.kerningPairs?.[0]?.amount !== -1) {
      throw new Error("Existing glyphs or kerningPairs were not preserved");
    }
    if (updated.ranges?.length !== 1 || updated.ranges[0].lower !== 32 || updated.ranges[0].upper !== 127) {
      throw new Error("Merged ranges were not saved correctly");
    }

    const uploadResponse = await fetch(`${baseUrl}/local/fonts/fRouteSmoke/ttf`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-File-Name": "RouteSmoke.otf"
      },
      body: Buffer.from("temporary-font-payload")
    });
    const uploadData = await uploadResponse.json();
    if (!uploadResponse.ok) throw new Error(uploadData.error || "Font upload failed");

    const detailResponse = await fetch(`${baseUrl}/local/fonts/fRouteSmoke`);
    const detail = await detailResponse.json();
    if (!detailResponse.ok) throw new Error(detail.error || "Font detail failed");
    if (!detail.includeTTF || !detail.ttfUrl || detail.ttfFile?.fileName !== "RouteSmoke.otf") {
      throw new Error("Uploaded TTF/OTF was not linked correctly");
    }

    const ttfResponse = await fetch(`${baseUrl}${detail.ttfUrl}`);
    if (!ttfResponse.ok) throw new Error("Uploaded font stream failed");
    if (ttfResponse.headers.get("content-type") !== "font/otf") {
      throw new Error(`Unexpected font Content-Type: ${ttfResponse.headers.get("content-type")}`);
    }
    await ttfResponse.arrayBuffer();

    const deleteResponse = await fetch(`${baseUrl}/local/fonts/fRouteSmoke`, { method: "DELETE" });
    const deleteData = await deleteResponse.json();
    if (!deleteResponse.ok) throw new Error(deleteData.error || "Font delete failed");
    if (fs.existsSync(path.join(tempRoot, "fonts", "fRouteSmoke"))) {
      throw new Error("Temporary font directory was not deleted");
    }
    const yyp = JSON.parse(fs.readFileSync(tempYyp, "utf8").replace(/,\s*([}\]])/g, "$1"));
    if ((yyp.resources || []).some((entry) =>
      String(entry?.id?.path || "") === "fonts/fRouteSmoke/fRouteSmoke.yy"
    )) {
      throw new Error("Font resource remained registered in .yyp");
    }

    console.log(JSON.stringify({
      ok: true,
      systemFontCount: systemList.count,
      systemFontFileStream: true,
      invalidSystemFontIdRejected: true,
      systemFontImport: true,
      invalidFontIdRejected: true,
      create: true,
      glyphsPreserved: true,
      rangesMerged: true,
      ttfUpload: true,
      delete: true
    }));
  } finally {
    server.kill("SIGTERM");
    await new Promise((resolve) => server.once("exit", resolve));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
