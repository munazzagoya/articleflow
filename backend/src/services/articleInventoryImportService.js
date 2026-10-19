import { readFile } from "node:fs/promises";
import { importInventorySnapshot } from "./articleInventoryService.js";

export async function importArticleInventoryFile(filePath, client) {
  const buffer = await readFile(filePath);
  const text = buffer.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(buffer)) {
    throw new TypeError("Article inventory must be valid UTF-8.");
  }

  let snapshot;
  try {
    snapshot = JSON.parse(text);
  } catch (error) {
    throw new TypeError("Article inventory file must contain valid JSON.", {
      cause: error,
    });
  }

  return importInventorySnapshot(snapshot, client);
}
