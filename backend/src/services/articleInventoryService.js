import { prisma } from "../db/prisma.js";

const allowedStatuses = new Set(["published", "queued"]);

function validateLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError("limit must be an integer between 1 and 100.");
  }
}

function searchText(query) {
  if (typeof query !== "string" || !query.trim()) {
    throw new TypeError("query must be a non-empty string.");
  }
  return query.trim();
}

export function normalizeArticleTopic(value) {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export async function findArticleTopicCandidates(
  query,
  { limit = 10, client = prisma } = {},
) {
  const term = searchText(query);
  validateLimit(limit);
  const tokens = [...new Set(normalizeArticleTopic(term).split(" ").filter(Boolean))];
  if (!tokens.length) return [];

  const records = await client.articleInventory.findMany({
    where: {
      OR: tokens.flatMap((token) => [
        { title: { contains: token } },
        { slug: { contains: token } },
      ]),
    },
    orderBy: [{ status: "asc" }, { title: "asc" }],
    take: 100,
  });
  const queryTokens = new Set(tokens);
  return records
    .map((record) => {
      const recordTokens = new Set(
        normalizeArticleTopic(`${record.title} ${record.slug}`).split(" "),
      );
      const overlap = [...queryTokens].filter((token) => recordTokens.has(token)).length;
      return {
        ...record,
        topicSimilarity: overlap / Math.max(queryTokens.size, recordTokens.size),
        queryTokenCoverage: overlap / queryTokens.size,
      };
    })
    .filter(({ queryTokenCoverage }) => queryTokenCoverage > 0)
    .sort(
      (left, right) =>
        right.topicSimilarity - left.topicSimilarity ||
        left.title.localeCompare(right.title),
    )
    .slice(0, limit);
}

export async function findInventoryBySlug(slug, client = prisma) {
  if (typeof slug !== "string" || !slug.trim()) {
    throw new TypeError("slug must be a non-empty string.");
  }
  const record = await client.articleInventory.findUnique({ where: { slug } });
  return record?.slug === slug ? record : null;
}

export async function findDuplicateTopicCandidates(
  query,
  { limit = 10, client = prisma } = {},
) {
  const term = searchText(query);
  validateLimit(limit);
  return client.articleInventory.findMany({
    where: {
      OR: [
        { title: { contains: term } },
        { slug: { contains: term.toLowerCase() } },
      ],
    },
    orderBy: [{ status: "asc" }, { title: "asc" }],
    take: limit,
  });
}

export async function findExistingArticleLinkCandidates(
  query,
  { limit = 10, client = prisma } = {},
) {
  return findDuplicateTopicCandidates(query, { limit, client });
}

export async function listInventory({ limit = 100, client = prisma } = {}) {
  validateLimit(limit);
  return client.articleInventory.findMany({
    orderBy: [{ status: "asc" }, { title: "asc" }],
    take: limit,
  });
}

export function validateInventorySnapshot(snapshot) {
  if (
    snapshot === null ||
    Array.isArray(snapshot) ||
    typeof snapshot !== "object" ||
    typeof snapshot.as_of !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.as_of) ||
    !Array.isArray(snapshot.articles) ||
    !Number.isInteger(snapshot.count) ||
    snapshot.count !== snapshot.articles.length
  ) {
    throw new TypeError("Inventory snapshot metadata or declared record count is invalid.");
  }

  const date = new Date(`${snapshot.as_of}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== snapshot.as_of) {
    throw new TypeError("Inventory snapshot date must be a real YYYY-MM-DD date.");
  }

  const validRecords = [];
  const invalidRecords = [];
  const groupedBySlug = new Map();

  for (const [index, record] of snapshot.articles.entries()) {
    const issues = [];
    if (record === null || Array.isArray(record) || typeof record !== "object") {
      invalidRecords.push({ index, issues: ["record must be an object"] });
      continue;
    }
    if (typeof record.title !== "string" || !record.title.trim() || record.title.length > 512) {
      issues.push("title");
    }
    if (
      typeof record.slug !== "string" ||
      record.slug.length > 191 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(record.slug)
    ) {
      issues.push("slug");
    }
    if (
      typeof record.url !== "string" ||
      record.url.length > 65535 ||
      !/^https?:\/\//i.test(record.url) ||
      !URL.canParse(record.url)
    ) {
      issues.push("url");
    }
    if (typeof record.status !== "string" || !allowedStatuses.has(record.status)) {
      issues.push("status");
    }
    if (issues.length) {
      invalidRecords.push({ index, issues });
      continue;
    }

    const normalized = {
      title: record.title,
      slug: record.slug,
      url: record.url,
      status: record.status,
      snapshotDate: date,
    };
    const existing = groupedBySlug.get(record.slug);
    if (!existing) {
      groupedBySlug.set(record.slug, { record: normalized, indexes: [index] });
    } else {
      existing.indexes.push(index);
      const same =
        existing.record.title === normalized.title &&
        existing.record.url === normalized.url &&
        existing.record.status === normalized.status;
      if (!same) {
        existing.conflicting = true;
      }
    }
  }

  const conflictingRecords = [];
  const records = [];
  for (const [slug, group] of groupedBySlug) {
    if (group.conflicting) {
      conflictingRecords.push({
        slug,
        indexes: group.indexes,
        reason: "duplicate source records for this slug have different values",
      });
    } else {
      records.push(group.record);
    }
  }

  return {
    snapshotDate: date,
    records,
    invalidRecords,
    conflictingRecords,
    duplicateRecordCount: snapshot.articles.length - records.length - invalidRecords.length,
  };
}

export async function importInventorySnapshot(snapshot, client = prisma) {
  const validated = validateInventorySnapshot(snapshot);

  const importRecords = async (transaction) => {
    const report = {
      declaredCount: snapshot.count,
      validSourceCount: snapshot.articles.length,
      inserted: 0,
      updated: 0,
      unchanged: 0,
      conflicting: [...validated.conflictingRecords],
      invalid: [...validated.invalidRecords],
      snapshotDate: snapshot.as_of,
    };

    for (const record of validated.records) {
      const existing = await transaction.articleInventory.findUnique({
        where: { slug: record.slug },
      });

      if (!existing) {
        await transaction.articleInventory.create({ data: record });
        report.inserted += 1;
        continue;
      }

      if (existing.url !== record.url) {
        report.conflicting.push({
          slug: record.slug,
          reason: "existing record URL differs; refusing to overwrite article identity",
        });
        continue;
      }

      const unchanged =
        existing.title === record.title &&
        existing.url === record.url &&
        existing.status === record.status &&
        existing.snapshotDate.toISOString().slice(0, 10) === snapshot.as_of;
      if (unchanged) {
        report.unchanged += 1;
        continue;
      }

      await transaction.articleInventory.update({
        where: { slug: record.slug },
        data: {
          title: record.title,
          url: record.url,
          status: record.status,
          snapshotDate: record.snapshotDate,
        },
      });
      report.updated += 1;
    }

    report.conflictingCount = report.conflicting.length;
    report.invalidCount = report.invalid.length;
    return report;
  };

  return typeof client.$transaction === "function"
    ? client.$transaction(importRecords, { isolationLevel: "Serializable" })
    : importRecords(client);
}
