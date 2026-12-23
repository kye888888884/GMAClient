export async function explorerRequest(url, body, signal) {
  const response = await fetch(url, body === undefined ? { cache: "no-store", signal } : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "리소스 요청에 실패했습니다.");
  return data;
}

export function readFolderContents(resourceType, folderPath) {
  return explorerRequest("/local/folders/contents?" + new URLSearchParams({ resourceType, folderPath }));
}

export async function createExplorerFolder(name, parentFolderPath) {
  const { folder } = await explorerRequest("/local/folders/create", { name, parentFolderPath });
  return folder;
}

export function deleteExplorerFolder(resourceType, folderPath, deleteContainedResources) {
  return explorerRequest("/local/folders/delete", { resourceType, folderPath, deleteContainedResources });
}

export function moveExplorerResource(item, targetFolderPath) {
  return explorerRequest("/local/explorer/move", { itemType: item.itemType, sourcePath: item.sourcePath, targetFolderPath });
}

export function loadExplorerOrder(signal) {
  return explorerRequest("/local/explorer/order", undefined, signal);
}

export function saveExplorerOrder(payload) {
  return explorerRequest("/local/explorer/order", payload);
}
