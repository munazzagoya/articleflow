function readFrontMatterTitle(frontMatter) {
  for (const field of ["h1", "title", "title_tag", "seo_title"]) {
    const titleLine = frontMatter.match(new RegExp(`^${field}:\\s*(.*?)\\s*$`, "m"));
    if (!titleLine) continue;

    const value = titleLine[1];
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        return JSON.parse(value);
      } catch {
        return value.slice(1, -1);
      }
    }
    if (value.startsWith("'") && value.endsWith("'")) {
      return value.slice(1, -1).replaceAll("''", "'");
    }
    return value;
  }
  return "";
}

function cleanHeadingText(value) {
  return value
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~`]/g, "")
    .trim();
}

function findFirstHeadingOne(markdown) {
  const lines = markdown.split(/(?<=\n)/);
  let offset = 0;
  let codeFence = null;

  for (const line of lines) {
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (!codeFence) {
        codeFence = fence[1][0];
      } else if (fence[1][0] === codeFence) {
        codeFence = null;
      }
    } else if (!codeFence) {
      const heading = line.match(/^ {0,3}#(?!#)\s+(.+?)\s*#*\s*(?:\r?\n)?$/);
      if (heading) {
        return {
          title: cleanHeadingText(heading[1]),
          index: offset,
          length: line.length,
        };
      }
    }
    offset += line.length;
  }

  return null;
}

export function parseArticleMarkdown(markdown) {
  if (typeof markdown !== "string") {
    return { title: "", body: "" };
  }

  const frontMatter = markdown.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  let body = frontMatter
    ? markdown.slice(frontMatter[0].length)
    : markdown.replace(/^\uFEFF/, "");
  let title = frontMatter ? readFrontMatterTitle(frontMatter[1]).trim() : "";
  const heading = findFirstHeadingOne(body);

  if (heading) {
    if (!title) {
      title = heading.title;
      body = `${body.slice(0, heading.index)}${body.slice(heading.index + heading.length)}`;
    } else if (cleanHeadingText(title).toLowerCase() === heading.title.toLowerCase()) {
      body = `${body.slice(0, heading.index)}${body.slice(heading.index + heading.length)}`;
    }
  }

  return { title, body };
}
