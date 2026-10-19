import { createHash } from "node:crypto";
import { Document, ExternalHyperlink, HeadingLevel, LevelFormat, Packer, Paragraph, TextRun } from "docx";
import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { prisma } from "../db/prisma.js";

export const docxMimeType =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export class DocumentExportError extends Error {
  constructor(code, message, httpStatus) {
    super(message);
    this.name = "DocumentExportError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function invalidFormatting() {
  return new DocumentExportError(
    "DOCUMENT_FORMATTING_INVALID",
    "The active Word formatting configuration is invalid.",
    503,
  );
}

export function validateDocumentFormatting(value) {
  const margins = value?.marginsInches;
  const headings = value?.headingSizesPt;
  const validFont = (font) =>
    typeof font === "string" &&
    font.trim().length > 0 &&
    font.length <= 64 &&
    !/[\u0000-\u001f\u007f]/.test(font);
  if (
    !value ||
    !["LETTER", "A4"].includes(value.pageSize) ||
    !margins ||
    !["top", "bottom", "left", "right"].every(
      (side) => Number.isFinite(margins[side]) && margins[side] >= 0.25 && margins[side] <= 2.5,
    ) ||
    !validFont(value.fontFamily) ||
    !validFont(value.headingFontFamily) ||
    !Number.isFinite(value.bodyFontSizePt) ||
    value.bodyFontSizePt < 8 ||
    value.bodyFontSizePt > 24 ||
    !headings ||
    ![1, 2, 3, 4, 5, 6].every(
      (level) => Number.isFinite(headings[String(level)]) &&
        headings[String(level)] >= 8 &&
        headings[String(level)] <= 48,
    ) ||
    !Number.isFinite(value.paragraphSpacingAfterPt) ||
    value.paragraphSpacingAfterPt < 0 ||
    value.paragraphSpacingAfterPt > 48 ||
    !Number.isFinite(value.lineSpacing) ||
    value.lineSpacing < 1 ||
    value.lineSpacing > 3
  ) {
    throw invalidFormatting();
  }
  return value;
}

function stripYamlFrontMatter(markdown) {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
}

function safeLink(value) {
  try {
    const parsed = new URL(value);
    return ["https:", "http:", "mailto:"].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function buildFormatting(markdownNodes, formatting) {
  const bodyFont = formatting.fontFamily;
  const headingFont = formatting.headingFontFamily;
  const spacing = {
    after: Math.round(formatting.paragraphSpacingAfterPt * 20),
    line: Math.round(formatting.lineSpacing * 240),
    lineRule: "auto",
  };
  const runOptions = (marks = {}, headingLevel) => ({
    font: headingLevel ? headingFont : marks.code ? "Courier New" : bodyFont,
    size: Math.round(
      (headingLevel
        ? formatting.headingSizesPt[String(headingLevel)]
        : formatting.bodyFontSizePt) * 2,
    ),
    ...(marks.strong ? { bold: true } : {}),
    ...(marks.emphasis ? { italics: true } : {}),
    ...(marks.delete ? { strike: true } : {}),
    ...(marks.code ? { font: "Courier New" } : {}),
  });

  function inlineChildren(nodes, marks = {}, headingLevel) {
    const children = [];
    for (const node of nodes ?? []) {
      if (node.type === "text") {
        children.push(new TextRun({ text: node.value, ...runOptions(marks, headingLevel) }));
      } else if (node.type === "break") {
        children.push(new TextRun({ text: "", break: 1, ...runOptions(marks, headingLevel) }));
      } else if (["strong", "emphasis", "delete", "inlineCode"].includes(node.type)) {
        children.push(...inlineChildren(node.children, {
          ...marks,
          ...(node.type === "strong" ? { strong: true } : {}),
          ...(node.type === "emphasis" ? { emphasis: true } : {}),
          ...(node.type === "delete" ? { delete: true } : {}),
          ...(node.type === "inlineCode" ? { code: true } : {}),
        }, headingLevel));
      } else if (node.type === "link") {
        const url = safeLink(node.url);
        const linkChildren = inlineChildren(node.children, marks, headingLevel);
        if (url) {
          children.push(new ExternalHyperlink({ link: url, children: linkChildren }));
        } else {
          children.push(...linkChildren);
        }
      }
    }
    return children;
  }

  function paragraph(nodes, options = {}) {
    return new Paragraph({
      children: inlineChildren(nodes, options.marks, options.headingLevel),
      spacing,
      ...(options.heading ? { heading: options.heading } : {}),
      ...(options.indent ? { indent: options.indent } : {}),
      ...(options.numbering ? { numbering: options.numbering } : {}),
      ...(options.bullet ? { bullet: options.bullet } : {}),
    });
  }

  const paragraphs = [];
  let orderedListCounter = 0;
  const orderedNumberings = [];
  const emitBlocks = (blocks, depth = 0) => {
    for (const node of blocks ?? []) {
      if (node.type === "heading") {
        const level = Math.min(Math.max(node.depth, 1), 6);
        paragraphs.push(paragraph(node.children, { heading: HeadingLevel[`HEADING_${level}`], headingLevel: level }));
      } else if (node.type === "paragraph") {
        paragraphs.push(paragraph(node.children));
      } else if (node.type === "list") {
        let numbering;
        if (node.ordered) {
          const reference = `articleflow-ordered-${orderedListCounter++}`;
          orderedNumberings.push({
            reference,
            levels: [{
              level: Math.min(depth, 8),
              format: LevelFormat.DECIMAL,
              text: `%${Math.min(depth, 8) + 1}.`,
              start: node.start ?? 1,
              style: { paragraph: { indent: { left: 720 * (depth + 1), hanging: 360 } } },
            }],
          });
          numbering = { reference, level: Math.min(depth, 8) };
        }
        for (const item of node.children) {
          const content = item.children.filter((child) => child.type !== "list");
          for (const child of content) {
            if (child.type === "paragraph") {
              paragraphs.push(paragraph(child.children, {
                ...(node.ordered
                  ? { numbering }
                  : { bullet: { indent: 720 * (depth + 1) } }),
              }));
            } else {
              emitBlocks([child], depth + 1);
            }
          }
          emitBlocks(item.children.filter((child) => child.type === "list"), depth + 1);
        }
      } else if (node.type === "blockquote") {
        emitBlocks(node.children, depth);
      } else if (node.type === "code") {
        const lines = node.value.split("\n");
        paragraphs.push(new Paragraph({
          children: lines.map((line, index) =>
            new TextRun({
              text: line,
              ...(index > 0 ? { break: 1 } : {}),
              ...runOptions({ code: true }),
            }),
          ),
          spacing,
        }));
      } else if (node.children) {
        emitBlocks(node.children, depth);
      }
    }
  };

  emitBlocks(markdownNodes);
  return { paragraphs, orderedNumberings };
}

export async function renderMarkdownToDocx(markdown, rawFormatting) {
  if (typeof markdown !== "string" || !markdown.trim()) {
    throw new DocumentExportError(
      "ARTICLE_CONTENT_UNAVAILABLE",
      "The saved article does not contain Markdown content.",
      409,
    );
  }
  const formatting = validateDocumentFormatting(rawFormatting);
  const body = stripYamlFrontMatter(markdown);
  const tree = unified().use(remarkParse).use(remarkGfm).parse(body);
  const { paragraphs, orderedNumberings } = buildFormatting(tree.children, formatting);
  const margins = formatting.marginsInches;
  const document = new Document({
    numbering: {
      config: orderedNumberings,
    },
    sections: [{
      properties: {
        page: {
          size: formatting.pageSize === "A4"
            ? { width: 11906, height: 16838 }
            : { width: 12240, height: 15840 },
          margin: {
            top: Math.round(margins.top * 1440),
            bottom: Math.round(margins.bottom * 1440),
            left: Math.round(margins.left * 1440),
            right: Math.round(margins.right * 1440),
          },
        },
      },
      children: paragraphs,
    }],
  });
  return Packer.toBuffer(document);
}

function filenameFor(keyword) {
  const slug = keyword
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 100);
  return `${slug || "article"}.docx`;
}

export async function exportSavedArticleDocx(
  { articleId, ownerId },
  client = prisma,
) {
  const article = await client.article.findFirst({
    where: { id: articleId, ownerId, status: "SUCCEEDED" },
    select: { id: true, keyword: true, generatedResponse: true },
  });
  if (!article) {
    throw new DocumentExportError(
      "ARTICLE_NOT_FOUND",
      "The saved article was not found.",
      404,
    );
  }
  if (!article.generatedResponse?.trim()) {
    throw new DocumentExportError(
      "ARTICLE_CONTENT_UNAVAILABLE",
      "The saved article does not contain Markdown content.",
      409,
    );
  }

  const settings = await client.documentExportSettings.findUnique({
    where: { id: "singleton" },
    include: {
      activeConfiguration: { include: { currentVersion: true } },
    },
  });
  if (!settings?.enabled) {
    throw new DocumentExportError(
      "DOCX_EXPORT_DISABLED",
      "Optional Word export has not been enabled by an administrator.",
      403,
    );
  }
  const configuration = settings.activeConfiguration;
  if (!configuration?.currentVersion) {
    throw new DocumentExportError(
      "DOCUMENT_CONFIGURATION_UNAVAILABLE",
      "No active Word formatting configuration is available.",
      503,
    );
  }

  const buffer = await renderMarkdownToDocx(
    article.generatedResponse,
    configuration.currentVersion.formatting,
  );
  const filename = filenameFor(article.keyword);
  const checksum = createHash("sha256").update(buffer).digest("hex");
  await client.generatedDocument.create({
    data: {
      articleId: article.id,
      configurationId: configuration.id,
      configurationVersionId: configuration.currentVersion.id,
      filename,
      mimeType: docxMimeType,
      fileSizeBytes: BigInt(buffer.length),
      checksum,
    },
  });
  return { buffer, filename };
}
