import { appendPromptVersion } from "./promptService.js";

export async function saveImportedInstructionVersion(
  {
    promptId,
    instructions,
    generationSettings,
    sourceDocumentMetadata,
    sourceDocumentSha256,
  },
  client,
) {
  return appendPromptVersion(
    {
      promptId,
      originalInstructions: instructions,
      generationSettings,
      sourceDocumentMetadata,
      sourceDocumentSha256,
    },
    client,
  );
}
