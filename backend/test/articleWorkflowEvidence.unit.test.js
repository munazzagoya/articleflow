import assert from "node:assert/strict";
import test from "node:test";
import {
  EvidenceReviewError,
  extractResearchClaims,
  getEvidenceReview,
  retrievePublicSource,
} from "../src/services/articleWorkflowEvidenceService.js";

test("research claim extraction creates stable unreviewed claims without asserting verification", () => {
  const research = "## Findings\n\nThe product contains 12 components. The process takes three weeks.\n\nThe product contains 12 components.";
  const first = extractResearchClaims(research);
  const second = extractResearchClaims(research);
  assert.equal(first.length, 2);
  assert.deepEqual(first.map(({ id }) => id), second.map(({ id }) => id));
  assert.ok(first.every((claim) => claim.status === "UNREVIEWED"));
  assert.ok(first.every((claim) => claim.sourceRefs.length === 0));
});

test("public retrieval rejects HTTP, private IP and local host URLs before making a request", async () => {
  await assert.rejects(retrievePublicSource("http://example.org"), {
    code: "SOURCE_URL_UNSUPPORTED",
  });
  await assert.rejects(retrievePublicSource("https://127.0.0.1/fact"), {
    code: "SOURCE_URL_UNSUPPORTED",
  });
  await assert.rejects(retrievePublicSource("https://localhost/fact"), {
    code: "SOURCE_URL_UNSUPPORTED",
  });
  await assert.rejects(retrievePublicSource("https://192.168.1.10/fact"), {
    code: "SOURCE_URL_UNSUPPORTED",
  });
});

test("public source retrieval follows bounded public redirects and extracts readable HTML without scripts", async () => {
  const requests = [];
  const result = await retrievePublicSource("https://source.example.org/start", {
    resolveAddresses: async () => [{ address: "93.184.216.34", family: 4 }],
    requestSource: async (url) => {
      requests.push(url.toString());
      if (requests.length === 1) return { statusCode: 302, headers: { location: "/article" }, body: "" };
      return {
        statusCode: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: "<html><head><title>Evidence source</title><script>fake claim</script></head><body><h1>Confirmed fact</h1><p>Public evidence text.</p></body></html>",
      };
    },
  });
  assert.equal(requests.length, 2);
  assert.equal(result.title, "Evidence source");
  assert.match(result.content, /Confirmed fact/);
  assert.match(result.content, /Public evidence text/);
  assert.doesNotMatch(result.content, /fake claim/);
  assert.equal(result.finalUrl, "https://source.example.org/article");
  assert.equal(result.retrievalStatus, "RETRIEVED");
});

test("public source retrieval refuses a redirect to a private address", async () => {
  await assert.rejects(retrievePublicSource("https://source.example.org/start", {
    resolveAddresses: async (host) => {
      if (host === "source.example.org") return [{ address: "93.184.216.34", family: 4 }];
      throw Object.assign(new Error("private host"), { code: "SOURCE_URL_UNSUPPORTED", httpStatus: 422 });
    },
    requestSource: async () => ({ statusCode: 302, headers: { location: "https://127.0.0.1/private" }, body: "" }),
  }), { code: "SOURCE_URL_UNSUPPORTED" });
});

test("evidence retrieval is owner-scoped and reports a missing workflow safely", async () => {
  const client = {
    articleWorkflowRun: { findFirst: async () => null },
  };
  await assert.rejects(getEvidenceReview({ workflowRunId: "missing", ownerId: "owner" }, { client }), (error) => {
    assert.ok(error instanceof EvidenceReviewError);
    assert.equal(error.code, "WORKFLOW_NOT_FOUND");
    assert.equal(error.httpStatus, 404);
    return true;
  });
});
