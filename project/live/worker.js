import { parentPort, workerData } from "node:worker_threads";
import { LiveCatalog } from "./catalog.js";

const catalog=new LiveCatalog(workerData.project,workerData.trackEarly);
catalog.revision=workerData.revision;
catalog.epoch=workerData.revision;
parentPort.on("message", msg=>{
  if (msg.op==="invalidate") { catalog.invalidate(msg); return; }
  if (msg.op==="verifyEarly") {
    let paths;
    try { paths=catalog.disk.verifyEarly(); } catch { paths=null; }
    parentPort.postMessage({op:"verified",paths});
    return;
  }
  const {id}=msg;
  try {
    const data=catalog.read(msg);
    // Serialize large room documents off the bridge's main event loop.
    const json=!Buffer.isBuffer(data);
    const bytes=json ? Buffer.from(JSON.stringify(data)) : data;
    const body=bytes.byteLength===bytes.buffer.byteLength ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length);
    parentPort.postMessage({id,body,json},[body]);
  } catch (error) {
    // Keep absolute filesystem paths and low-level read failures off the wire.
    const status=error.status ?? (["ENOENT","EBUSY","EPERM","EACCES"].includes(error.code)?409:422);
    parentPort.postMessage({id,status,error:error.status ? error.message : "프로젝트 파일이 변경 중이거나 형식이 올바르지 않습니다."});
  }
});
