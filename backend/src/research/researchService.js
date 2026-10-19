const implementedAdapters = new Map();

export function registerResearchAdapter(identifier, adapter) {
  if (typeof identifier !== "string" || !identifier.trim()) {
    throw new TypeError("Research adapter identifier must be a non-empty string.");
  }
  if (!adapter || typeof adapter.research !== "function") {
    throw new TypeError("Research adapter must implement research().");
  }
  implementedAdapters.set(identifier, adapter);
}

export async function getResearchReport(
  { workflow, keyword, promptInstructions },
) {
  const report = {
    enabled: workflow.researchEnabled,
    available: false,
    provider: workflow.researchProvider?.identifier ?? null,
    sources: [],
    keywordPhrase: {
      submitted: keyword,
      recommendation: keyword,
      status: "unverified",
      note: "This is the submitted phrase only; it has not been checked for search volume or confirmed as the shortest natural phrase.",
    },
    limitations: [
      "No external research or live keyword-volume verification was performed.",
      "Facts and search-volume claims have not been independently verified.",
    ],
  };

  if (!workflow.researchEnabled || !workflow.researchProvider?.enabled) {
    report.reason = "No enabled research provider is selected for this workflow.";
    return report;
  }

  const adapter = implementedAdapters.get(workflow.researchProvider.identifier);
  if (!adapter) {
    report.reason = `The configured research provider "${workflow.researchProvider.identifier}" has no installed adapter.`;
    return report;
  }

  const result = await adapter.research({
    keyword,
    promptInstructions,
    configuration: workflow.researchProvider.configurationMetadata,
  });
  report.available = true;
  report.sources = Array.isArray(result.sources) ? result.sources : [];
  report.limitations = Array.isArray(result.limitations) ? result.limitations : [];
  return report;
}

export function formatResearchContext(report) {
  return [
    "RESEARCH CAPABILITY REPORT (operational context; does not modify the saved prompt):",
    JSON.stringify(report),
    "Do not state that facts, sources, or keyword search volume were independently verified unless the supplied research report contains verified evidence.",
    "Do not invent research sources, citations, search-volume figures, or URLs.",
  ].join("\n");
}
