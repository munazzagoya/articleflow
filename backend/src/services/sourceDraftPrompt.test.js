
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildSourceDraftPrompt
} from "./sourceDraftPrompt.js";

test("creates a source-only research request", () => {
  const result = buildSourceDraftPrompt({
    keyword: "Onit Matter Module",
    stagePrompt: "Prepare a factual research draft.",
    sourceText: "The supplied material describes matter intake."
  });

  assert.match(result.instructions, /research draft/i);
  assert.match(result.instructions, /Do not invent/);

  const input = JSON.parse(result.input);
  assert.equal(input.keyword, "Onit Matter Module");
  assert.match(input.source_material, /matter intake/);
});

test("rejects missing source material", () => {
  assert.throws(() => {
    buildSourceDraftPrompt({
      keyword: "Onit Matter Module",
      stagePrompt: "Prepare research.",
      sourceText: ""
    });
  });
});

