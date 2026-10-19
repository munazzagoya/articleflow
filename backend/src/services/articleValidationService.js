function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseScalar(value) {
  const trimmed = value.trim();
  if (/^-?\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed;
}

function extractFrontMatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { fields: null, body: markdown };
  }
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const field = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (field) fields[field[1]] = parseScalar(field[2]);
  }
  return { fields, body: markdown.slice(match[0].length) };
}

function markdownText(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/[*_~>#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function countMatches(text, pattern, flags = "gi") {
  const globalFlags = flags.includes("g") ? flags : `${flags}g`;
  return [...text.matchAll(new RegExp(pattern, globalFlags))].length;
}

function add(checks, name, passed, details) {
  checks.push({
    requirement: name,
    status: passed ? "passed" : "failed",
    details,
  });
}

function addUnverified(checks, name, details) {
  checks.push({ requirement: name, status: "unverified", details });
}

function countWords(text) {
  return text.match(/\b[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*\b/gu)?.length ?? 0;
}

function getMarkdownLinks(markdown) {
  return [...markdown.matchAll(/\[([^\]]+)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)]
    .map((match) => ({ anchor: match[1], url: match[2] }));
}

function getHeadingLines(body, level) {
  return body.split(/\r?\n/).filter((line) => new RegExp(`^#{${level}}\\s+`).test(line));
}

function sentence(text) {
  return text.match(/[^.!?]+[.!?]+|[^.!?]+$/)?.[0]?.trim() ?? "";
}

function validateFrontMatter(checks, fields, frontmatterConfig, company) {
  const definitions = Array.isArray(frontmatterConfig?.fields)
    ? frontmatterConfig.fields
    : [];
  if (!fields) {
    add(checks, "Markdown front matter", false, "Expected YAML front matter between --- fences.");
    return;
  }
  add(checks, "Markdown front matter", true, "Opening and closing front matter fences are present.");

  const allowed = new Set(definitions.map(({ name }) => name));
  if (frontmatterConfig?.allow_additional_fields === false) {
    const unexpected = Object.keys(fields).filter((name) => !allowed.has(name));
    add(
      checks,
      "Front matter fields",
      unexpected.length === 0,
      unexpected.length ? `Unexpected fields: ${unexpected.join(", ")}` : "No unconfigured fields.",
    );
  }

  for (const definition of definitions) {
    const value = fields[definition.name];
    if (definition.required && (value === undefined || value === null || value === "")) {
      add(checks, `Front matter ${definition.name}`, false, "Required field is missing or empty.");
      continue;
    }
    if (value === undefined || value === null) continue;
    const text = String(value);
    if (definition.type === "string" && typeof value !== "string") {
      add(checks, `Front matter ${definition.name}`, false, "Value must be a string.");
      continue;
    }
    if (
      definition.max_length_exclusive !== undefined &&
      text.length >= definition.max_length_exclusive
    ) {
      add(checks, `Front matter ${definition.name} length`, false, `Length ${text.length} must be less than ${definition.max_length_exclusive}.`);
    }
    if (definition.min_length !== undefined && text.length < definition.min_length) {
      add(checks, `Front matter ${definition.name} length`, false, `Length ${text.length} is below ${definition.min_length}.`);
    }
    if (definition.max_length !== undefined && text.length > definition.max_length) {
      add(checks, `Front matter ${definition.name} length`, false, `Length ${text.length} exceeds ${definition.max_length}.`);
    }
    if (definition.no_em_dash === true) {
      add(
        checks,
        `Front matter ${definition.name} em dash`,
        !text.includes("—"),
        "Em dashes are not allowed in this field.",
      );
    }
    if (definition.const !== undefined) {
      add(checks, `Front matter ${definition.name} value`, value === definition.const, `Expected ${JSON.stringify(definition.const)}.`);
    }
    if (Array.isArray(definition.values)) {
      add(checks, `Front matter ${definition.name} allowed value`, definition.values.includes(value), `Value must be one of the configured allowed values.`);
    }
    if (definition.pattern) {
      let matches = false;
      try {
        matches = new RegExp(definition.pattern).test(text);
      } catch (error) {
        addUnverified(checks, `Front matter ${definition.name} pattern`, `Configured regular expression is invalid: ${error.message}`);
        continue;
      }
      add(checks, `Front matter ${definition.name} pattern`, matches, `Must match configured pattern ${definition.pattern}.`);
    }
    if (definition.computed_from) {
      const source = fields[definition.computed_from];
      add(
        checks,
        `Front matter ${definition.name} computed value`,
        Number.isInteger(value) && value === String(source ?? "").length,
        `Must equal the character length of ${definition.computed_from}.`,
      );
    }
    if (definition.format === "comma-separated") {
      const values = text.split(",").map((item) => item.trim()).filter(Boolean);
      const passed =
        (definition.min_items === undefined || values.length >= definition.min_items) &&
        (definition.max_items === undefined || values.length <= definition.max_items);
      add(checks, `Front matter ${definition.name} item count`, passed, `Found ${values.length} comma-separated values.`);
    }
    if (definition.sentences !== undefined) {
      const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
      add(checks, `Front matter ${definition.name} sentence count`, sentences.length === definition.sentences, `Found ${sentences.length}; expected ${definition.sentences}.`);
    }
    if (definition.must_differ_from) {
      add(
        checks,
        `Front matter ${definition.name} differs from ${definition.must_differ_from}`,
        text.trim().toLowerCase() !== String(fields[definition.must_differ_from] ?? "").trim().toLowerCase(),
        "The configured fields must not be identical.",
      );
    }
    if (definition.forbid_brand_suffix && typeof value === "string") {
      const hasSuffix =
        typeof company === "string" &&
        new RegExp(`(?:\\||-)\\s*${escapeRegExp(company)}\\s*$`, "i").test(value);
      add(checks, `Front matter ${definition.name} brand suffix`, !hasSuffix, "Configured brand suffixes are not allowed.");
    }
  }

  if (Array.isArray(frontmatterConfig?.field_order)) {
    const actual = Object.keys(fields);
    add(
      checks,
      "Front matter field order",
      frontmatterConfig.field_order.every((name, index) => actual[index] === name),
      "Field keys are checked against the order configured in the active prompt.",
    );
  }
}

function validateHeadings(checks, body, rules) {
  const sectionHeadingRule = rules.body?.section_headings?.find((rule) =>
    typeof rule === "string" ? rule.match(/^Every (#{1,6}) heading/i) : false,
  );
  const sectionLevel = sectionHeadingRule?.match(/^Every (#{1,6}) heading/i)?.[1].length ?? 2;
  const headings = getHeadingLines(body, sectionLevel);
  const conclusionHeading = rules.ending?.conclusion?.heading;
  const conclusionIndex =
    typeof conclusionHeading === "string"
      ? headings.findIndex((heading) => heading.trim() === conclusionHeading)
      : -1;
  const sectionCount = conclusionIndex < 0 ? headings.length : conclusionIndex;
  const configured = rules.body?.content_sections_before_conclusion;
  if (configured) {
    const passed =
      sectionCount >= configured.min && sectionCount <= configured.max;
    add(checks, "Content section count", passed, `Found ${sectionCount}; expected ${configured.min}-${configured.max} before the conclusion.`);
  }
  if (
    Array.isArray(rules.body?.section_headings) &&
    rules.body.section_headings.some((rule) => /real question/i.test(rule))
  ) {
    const invalid = headings
      .slice(0, conclusionIndex < 0 ? headings.length : conclusionIndex)
      .filter((heading) => !heading.trim().endsWith("?"));
    add(checks, "Content section headings are questions", invalid.length === 0, invalid.length ? `${invalid.length} pre-conclusion section heading(s) are not questions.` : "All pre-conclusion section headings are questions.");
  }
  const expectedEnding = rules?.ending?.order;
  if (Array.isArray(expectedEnding)) {
    const endings = expectedEnding.filter((heading) => /^#{1,6}\s/.test(heading));
    const headingLevels = [...new Set(endings.map((heading) => heading.match(/^#+/)[0].length))];
    const allConfiguredHeadings = headingLevels
      .flatMap((level) => getHeadingLines(body, level))
      .sort((left, right) => body.indexOf(left) - body.indexOf(right));
    const actual = allConfiguredHeadings.slice(-endings.length).map((heading) => heading.trim());
    add(checks, "Ending heading order", endings.every((heading, index) => actual[index] === heading), `Expected final headings: ${endings.join(", ")}.`);
  }
  const exactDisclaimer = rules?.ending?.disclaimer?.exact_markdown;
  if (typeof exactDisclaimer === "string") {
    add(checks, "Exact disclaimer", body.trimEnd().endsWith(exactDisclaimer), "The configured disclaimer must be preserved exactly at the end.");
  }
  const faqCount = rules?.ending?.faq?.question_count;
  if (Number.isInteger(faqCount)) {
    const lines = body.split(/\r?\n/);
    const faqIndex = lines.findIndex((line) => line.trim() === rules.ending.faq.heading);
    const questionLevel =
      rules.ending.faq.question_format?.match(/^(#{1,6})\s/)?.[1].length ?? 3;
    const questionPattern = new RegExp(`^#{${questionLevel}}\\s+`);
    const following = faqIndex < 0 ? [] : lines.slice(faqIndex + 1);
    const questions = following.filter((line) => questionPattern.test(line));
    add(checks, "FAQ question count", questions.length === faqCount, `Found ${questions.length}; expected ${faqCount}.`);
  }
  return { headings, conclusionIndex, conclusionHeading };
}

function validateKeyword(checks, fields, body, rules, wordCount) {
  const frontmatterFields = rules?.frontmatter?.fields ?? [];
  const inferredKeywordField =
    frontmatterFields.find(({ name, notes }) =>
      /keyword/i.test(name) && /exact focus phrase/i.test(notes ?? ""),
    )?.name;
  const keywordField = rules.keyword.frontmatter_field ?? inferredKeywordField;
  const keyword = keywordField ? fields?.[keywordField] : undefined;
  if (
    frontmatterFields.some((definition) => definition.must_have_search_volume === true)
  ) {
    addUnverified(checks, "Search volume", "Live keyword search volume was not checked because no authorized research adapter is configured.");
  }
  if (typeof keyword !== "string" || !keyword.trim()) {
    addUnverified(checks, "Keyword placement and density", "The active prompt's configured primary keyword field is missing.");
    return;
  }
  const placementRules = rules.keyword.must_appear_in ?? [];
  const hasPlacement = (pattern) =>
    Array.isArray(placementRules) &&
    placementRules.some((rule) => typeof rule === "string" && pattern.test(rule));
  const range = rules.keyword.exact_phrase_count_in_body;
  const count = countMatches(body, escapeRegExp(keyword), "gi");
  if (range) {
    add(checks, "Exact keyword phrase count", count >= range.min && count <= range.max, `Found ${count}; expected ${range.min}-${range.max}.`);
  }
  const densityRange = rules.keyword.density_percent;
  if (densityRange) {
    const keywordWords = countWords(keyword);
    const density = wordCount ? (count * keywordWords * 100) / wordCount : 0;
    add(checks, "Keyword density", density >= densityRange.min && density <= densityRange.max, `Calculated density ${density.toFixed(2)}%; expected ${densityRange.min}-${densityRange.max}%.`);
  }

  const lines = body.split(/\r?\n/);
  if (hasPlacement(/\bh1\b/i)) {
    const h1 = lines.find((line) => /^#\s+/.test(line))?.replace(/^#\s+/, "") ?? "";
    add(checks, "Keyword in H1", h1.toLowerCase().includes(keyword.toLowerCase()), "The exact focus phrase must appear in the H1.");
  }

  if (hasPlacement(/first sentence of the intro/i)) {
    const firstSentence = sentence(
      lines.filter((line) => !/^#{1,6}\s/.test(line)).join(" "),
    );
    add(checks, "Keyword in introduction opener", firstSentence.toLowerCase().includes(keyword.toLowerCase()), "The configured introduction opener must include the exact focus phrase.");
  }
  if (hasPlacement(/section heading.*opener/i)) {
    const strongHeading = lines.findIndex(
      (line) => /^##\s+/.test(line) && line.toLowerCase().includes(keyword.toLowerCase()),
    );
    const headingOpener =
      strongHeading < 0
        ? ""
        : sentence(lines.slice(strongHeading + 1).find((line) => line.trim()) ?? "");
    add(checks, "Keyword in section heading and opener", strongHeading >= 0 && headingOpener.toLowerCase().includes(keyword.toLowerCase()), "A configured section heading and its first sentence must include the exact focus phrase.");
  }
  if (hasPlacement(/conclusion opener/i)) {
    const conclusionHeading = rules.ending?.conclusion?.heading;
    const conclusion =
      typeof conclusionHeading !== "string"
        ? -1
        : lines.findIndex((line) => line.trim() === conclusionHeading);
    const conclusionOpener =
      conclusion < 0
        ? ""
        : sentence(lines.slice(conclusion + 1).find((line) => line.trim()) ?? "");
    add(checks, "Keyword in conclusion opener", conclusionOpener.toLowerCase().startsWith(keyword.toLowerCase()), "The configured conclusion must open with the exact focus phrase.");
  }
  if (hasPlacement(/first faq question and answer/i)) {
    const faqHeading = rules.ending?.faq?.heading;
    const faq =
      typeof faqHeading !== "string"
        ? -1
        : lines.findIndex((line) => line.trim() === faqHeading);
    const faqQuestion =
      faq < 0 ? -1 : lines.findIndex((line, index) => index > faq && /^#{3,6}\s+/.test(line));
    const faqAnswer =
      faqQuestion < 0
        ? ""
        : sentence(lines.slice(faqQuestion + 1).find((line) => line.trim()) ?? "");
    add(checks, "Keyword in first FAQ question and answer", faqQuestion >= 0 && lines[faqQuestion].toLowerCase().includes(keyword.toLowerCase()) && faqAnswer.toLowerCase().includes(keyword.toLowerCase()), "The configured first FAQ question and its answer must include the exact focus phrase.");
  }
}

function validateLinks(checks, markdown, linkRules, inventory, researchReport) {
  const links = getMarkdownLinks(markdown);
  const inventoryByUrl = new Map(inventory.map((record) => [record.url, record]));
  const knownHosts = new Set(
    inventory.map((record) => {
      try {
        return new URL(record.url).host.toLowerCase();
      } catch {
        return "";
      }
    }),
  );
  const internal = [];
  const external = [];
  const invalidInternal = [];
  const invalidUrls = [];
  for (const link of links) {
    let url;
    try {
      url = new URL(link.url);
    } catch {
      invalidUrls.push(link);
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      invalidUrls.push(link);
      continue;
    }
    if (knownHosts.has(url.host.toLowerCase())) {
      if (inventoryByUrl.has(link.url)) internal.push(link);
      else invalidInternal.push(link);
    } else {
      external.push(link);
    }
  }
  const internalRules = linkRules?.internal;
  if (internalRules) {
    add(
      checks,
      "Internal link count",
      internal.length >= internalRules.min && internal.length <= internalRules.max,
      `Found ${internal.length}; expected ${internalRules.min}-${internalRules.max}.`,
    );
  }
  add(
    checks,
    "Internal URLs come from inventory",
    invalidInternal.length === 0,
    invalidInternal.length ? `${invalidInternal.length} internal link(s) do not exactly match an inventory URL.` : "Every internal URL exactly matches an inventory record.",
  );
  add(
    checks,
    "Markdown links use valid HTTP URLs",
    invalidUrls.length === 0,
    invalidUrls.length ? `${invalidUrls.length} link(s) are relative, malformed, or use a non-HTTP scheme.` : "All links use absolute HTTP or HTTPS URLs.",
  );
  if (linkRules?.external?.max !== undefined) {
    add(checks, "External link count", external.length <= linkRules.external.max, `Found ${external.length}; maximum ${linkRules.external.max}.`);
  }
  if (linkRules?.external?.never_link_domains) {
    const banned = new Set(linkRules.external.never_link_domains.map((host) => host.toLowerCase()));
    const offending = external.filter((link) => {
      try {
        return banned.has(new URL(link.url).hostname.toLowerCase());
      } catch {
        return false;
      }
    });
    add(checks, "Restricted link domains", offending.length === 0, offending.length ? `Found ${offending.length} link(s) to configured restricted domains.` : "No restricted link domains found.");
  }
  if (external.length > 0) {
    addUnverified(
      checks,
      "External source verification",
      researchReport.available
        ? "External URLs are syntactically present but their content was not independently verified by this validator."
        : "No external research provider is available to verify linked facts or source content.",
    );
  }
  return { links, internal, external, invalidInternal, invalidUrls };
}

export function validateGeneratedArticle({
  markdown,
  promptInstructions,
  inventory = [],
  inventoryFreshness = null,
  researchReport = { available: false },
}) {
  if (typeof markdown !== "string" || !markdown.trim()) {
    throw new TypeError("Generated Markdown must be a non-empty string.");
  }
  let rules;
  try {
    rules = JSON.parse(promptInstructions);
  } catch (error) {
    throw new TypeError("The active prompt version does not contain valid JSON validation rules.", { cause: error });
  }
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) {
    throw new TypeError("The active prompt version must contain a JSON object.");
  }

  const checks = [];
  const { fields, body } = extractFrontMatter(markdown);
  validateFrontMatter(checks, fields, rules.frontmatter, rules.meta?.company);

  const duplicateTopicRuleConfigured =
    Array.isArray(rules.deliverable?.pre_write_checks) &&
    rules.deliverable.pre_write_checks.some(
      (check) =>
        typeof check === "string" &&
        /duplicate|matches?.{0,20}inventory|inventory.{0,30}matches?/i.test(check),
    );
  if (duplicateTopicRuleConfigured) {
    addUnverified(
      checks,
      "Original prompt duplicate-topic restriction",
      "Not evaluated: an explicitly approved application-level exception allows generation for matching or similar inventory topics.",
    );
  }

  const bodyRules = rules.body ?? {};
  const plainBody = markdownText(body);
  const wordCount = countWords(plainBody);
  if (bodyRules.word_count) {
    const { min, max } = bodyRules.word_count;
    add(checks, "Body word count", wordCount >= min && wordCount <= max, `Found ${wordCount}; expected ${min}-${max}, excluding front matter.`);
  }
  const headings = validateHeadings(checks, body, rules);
  const freshnessRequired =
    Array.isArray(rules.deliverable?.pre_write_checks) &&
    rules.deliverable.pre_write_checks.some(
      (check) =>
        typeof check === "string" &&
        /refreshed inventory|inventory.*weeks/i.test(check),
    );
  if (freshnessRequired) {
    add(
      checks,
      "Inventory snapshot freshness",
      Boolean(inventoryFreshness?.refreshedWithinTwoWeeks),
      inventoryFreshness?.snapshotDate
        ? `Inventory snapshot date ${inventoryFreshness.snapshotDate}; age ${inventoryFreshness.ageDays} day(s).`
        : "Inventory snapshot date is unavailable.",
    );
  }

  if (bodyRules.bullets?.total) {
    const bullets = body.split(/\r?\n/).filter((line) => /^\s*[-*+]\s+/.test(line));
    const boldLeadIns = bullets.filter((line) => /^\s*[-*+]\s+\*\*[^*]+\*\*\./.test(line));
    const { min, max } = bodyRules.bullets.total;
    add(checks, "Bullet count", bullets.length >= min && bullets.length <= max, `Found ${bullets.length}; expected ${min}-${max}.`);
    add(checks, "Bullet lead-in format", boldLeadIns.length === bullets.length, `${boldLeadIns.length} of ${bullets.length} bullets use a bolded lead-in.`);
  }

  if (bodyRules.concreteness?.min_specific_figures !== undefined) {
    const specificFigures = countMatches(
      plainBody,
      "\\b\\d+(?:\\.\\d+)?(?:\\s?%|\\s?(?:to|–|-)\\s?\\d+(?:\\.\\d+)?|\\s?(?:days?|weeks?|months?|years?|users?|records?|items?|hours?))?\\b",
      "gi",
    );
    add(checks, "Specific figure count", specificFigures >= bodyRules.concreteness.min_specific_figures, `Found ${specificFigures}; minimum ${bodyRules.concreteness.min_specific_figures}.`);
  }

  if (rules.keyword) validateKeyword(checks, fields, body, rules, wordCount);

  if (Array.isArray(rules.banned?.patterns)) {
    for (const banned of rules.banned.patterns) {
      try {
        const flags = banned.flags ?? "g";
        const subject =
          banned.scope === "body"
            ? body
            : banned.scope === "frontmatter"
              ? markdown.slice(0, markdown.length - body.length)
              : markdown;
        const matchCount = countMatches(subject, banned.regex, flags);
        add(checks, `Restricted pattern ${banned.id}`, matchCount === 0, matchCount ? `Found ${matchCount} match(es) for the configured pattern.` : "No configured restricted pattern found.");
      } catch (error) {
        addUnverified(checks, `Restricted pattern ${banned.id}`, `Configured regular expression could not be evaluated: ${error.message}`);
      }
    }
  }

  const links = validateLinks(checks, markdown, rules.links, inventory, researchReport);
  const configuredProseSection = Object.values(rules.ending ?? {}).find(
    (section) =>
      section &&
      typeof section === "object" &&
      typeof section.heading === "string" &&
      typeof section.first_sentence === "string",
  );
  if (Array.isArray(headings.headings) && configuredProseSection) {
    const helpHeading = headings.headings.findIndex((line) => line.trim() === configuredProseSection.heading);
    const lines = body.split(/\r?\n/);
    const helpLine =
      helpHeading < 0
        ? -1
        : lines.findIndex((line) => line.trim() === configuredProseSection.heading);
    const opener = helpLine < 0 ? "" : sentence(lines.slice(helpLine + 1).find((line) => line.trim()) ?? "");
    addUnverified(checks, "Configured section prose semantics", opener ? "The exact service-cluster opener and its semantic correctness require human review." : "The configured service section or opener is missing.");
  }
  addUnverified(checks, "Semantic quality and factual accuracy", "Sentence quality, factual truth, and exact evidence support require human review or authorized research.");

  const passed = checks.filter((item) => item.status === "passed").length;
  const failed = checks.filter((item) => item.status === "failed").length;
  const unverified = checks.filter((item) => item.status === "unverified").length;
  return {
    valid: failed === 0,
    summary: { passed, failed, unverified },
    checks,
    inventoryLinkSummary: {
      total: links.links.length,
      validInternal: links.internal.length,
      external: links.external.length,
      invalidInternal: links.invalidInternal.length,
      invalidUrls: links.invalidUrls.length,
    },
  };
}
