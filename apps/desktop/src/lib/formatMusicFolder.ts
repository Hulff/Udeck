/**
 * Formats a music folder path or Android SAF `content://` tree URI into a
 * human-readable folder label for display in Settings.
 */
export function formatMusicFolderDisplay(
  rawPath: string | null | undefined,
  isSaf: boolean,
): string {
  const trimmed = rawPath?.trim() ?? "";
  if (!trimmed) {
    return isSaf ? "Nenhuma pasta selecionada" : "Pasta padrão do sistema";
  }
  if (!trimmed.startsWith("content://")) {
    return trimmed;
  }

  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  const treeIdx = withoutQuery.indexOf("/tree/");
  const docIdx = withoutQuery.indexOf("/document/");

  let encodedTarget = "";
  if (treeIdx >= 0) {
    const afterTree = withoutQuery.slice(treeIdx + "/tree/".length);
    const nestedDocIdx = afterTree.indexOf("/document/");
    encodedTarget = nestedDocIdx >= 0 ? afterTree.slice(0, nestedDocIdx) : afterTree;
  } else if (docIdx >= 0) {
    encodedTarget = withoutQuery.slice(docIdx + "/document/".length);
  }

  let decoded = encodedTarget;
  try {
    decoded = decodeURIComponent(encodedTarget);
  } catch {
    // Keep raw segment if URI encoding is malformed.
  }

  const cleanDecoded = decoded.replace(/^\/+|\/+$/g, "");
  if (!cleanDecoded) {
    return "Pasta selecionada";
  }

  const colonIdx = cleanDecoded.indexOf(":");
  if (colonIdx >= 0) {
    const volume = cleanDecoded.slice(0, colonIdx).trim();
    const relPath = cleanDecoded.slice(colonIdx + 1).replace(/^\/+|\/+$/g, "");
    if (volume.toLowerCase() === "primary") {
      return relPath || "Armazenamento interno";
    }
    return relPath ? `${relPath} (Cartão SD)` : "Cartão SD";
  }

  const parts = cleanDecoded.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? cleanDecoded;
}
