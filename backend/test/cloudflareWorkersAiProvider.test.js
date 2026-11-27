import assert from "node:assert/strict";
import test from "node:test";
import { createCloudflareWorkersAiProvider } from "../src/providers/cloudflareWorkersAiProvider.js";

const model = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

test("Cloudflare adapter sends the MySQL-selected model and exact active prompt", async () => {
  let requestUrl;
  let requestOptions;
  const exactInstructions = '{"source":"complete database prompt"}';
  const provider = createCloudflareWorkersAiProvider({
    accountId: "test-account-id",
    apiToken: "test-only-token",
    fetchImplementation: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(JSON.stringify({
        success: true,
        result: {
          response: "# Article Markdown",
          finish_reason: "stop",
          usage: { total_tokens: 27 },
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });

  const result = await provider.generate({
    model,
    systemInstruction: exactInstructions,
    contents: "Keyword and inventory context",
    maxOutputTokens: 7000,
    temperature: 0.3,
    timeoutMs: 12000,
  });

  assert.equal(
    decodeURIComponent(new URL(requestUrl).pathname),
    `/client/v4/accounts/test-account-id/ai/run/${model}`,
  );
  assert.equal(requestOptions.method, "POST");
  assert.equal(requestOptions.headers.Authorization, "Bearer test-only-token");
  assert.ok(requestOptions.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(requestOptions.body), {
    messages: [
      { role: "system", content: exactInstructions },
      { role: "user", content: "Keyword and inventory context" },
    ],
    max_tokens: 7000,
    temperature: 0.3,
  });
  assert.deepEqual(result, {
    text: "# Article Markdown",
    finishReason: "stop",
    usage: { total_tokens: 27 },
    responseId: null,
  });
});

test("Cloudflare adapter refuses missing credentials and malformed model IDs before fetch", async () => {
  let called = false;
  const fetchImplementation = async () => {
    called = true;
    throw new Error("Fetch must not be called.");
  };
  const makeProvider = (options) =>
    createCloudflareWorkersAiProvider({ fetchImplementation, ...options });

  await assert.rejects(
    makeProvider({ accountId: "", apiToken: "token" }).generate({ model }),
    (error) => error.code === "API_KEY_MISSING" && error.httpStatus === 503,
  );
  await assert.rejects(
    makeProvider({ accountId: "account", apiToken: "" }).generate({ model }),
    (error) => error.code === "API_KEY_MISSING" && error.httpStatus === 503,
  );
  await assert.rejects(
    makeProvider({ accountId: "account", apiToken: "token" }).generate({
      model: "untrusted/path",
    }),
    (error) => error.code === "MODEL_NOT_CONFIGURED" && error.httpStatus === 503,
  );
  assert.equal(called, false);
});

test("Cloudflare adapter classifies authentication, quota, model, and timeout failures safely", async (context) => {
  const cases = [
    [401, "PROVIDER_AUTHENTICATION_FAILED", 502],
    [403, "PROVIDER_AUTHENTICATION_FAILED", 502],
    [404, "MODEL_UNAVAILABLE", 503],
    [429, "QUOTA_EXHAUSTED", 429],
  ];

  for (const [status, code, httpStatus] of cases) {
    await context.test(`HTTP ${status}`, async () => {
      const provider = createCloudflareWorkersAiProvider({
        accountId: "account",
        apiToken: "token",
        fetchImplementation: async () => new Response("upstream details", { status }),
      });
      await assert.rejects(
        provider.generate({ model }),
        (error) =>
          error.code === code &&
          error.httpStatus === httpStatus &&
          !error.message.includes("upstream details"),
      );
    });
  }

  const timeoutProvider = createCloudflareWorkersAiProvider({
    accountId: "account",
    apiToken: "token",
    fetchImplementation: async () => {
      const error = new Error("timeout");
      error.name = "TimeoutError";
      throw error;
    },
  });
  await assert.rejects(
    timeoutProvider.generate({ model }),
    (error) => error.code === "GENERATION_TIMEOUT" && error.httpStatus === 504,
  );
});

test("Cloudflare adapter reports invalid JSON and invalid success payloads", async (context) => {
  const invalidResponses = [
    ["non-JSON body", () => new Response("<html>proxy error</html>", { status: 200 })],
    ["missing text result", () => new Response(JSON.stringify({ success: true, result: {} }), { status: 200 })],
  ];

  for (const [name, responseFactory] of invalidResponses) {
    await context.test(name, async () => {
      const provider = createCloudflareWorkersAiProvider({
        accountId: "account",
        apiToken: "token",
        fetchImplementation: async () => responseFactory(),
      });
      await assert.rejects(
        provider.generate({ model }),
        (error) =>
          error.code === "PROVIDER_INVALID_RESPONSE" &&
          error.httpStatus === 502 &&
          !error.message.includes("proxy error"),
      );
    });
  }
});

test("Cloudflare adapter distinguishes rejected requests, oversized input, upstream outages, and connection failures", async (context) => {
  const cases = [
    ["invalid request", 400, "PROVIDER_REJECTED_REQUEST", 502],
    ["request too large", 413, "PROVIDER_REQUEST_TOO_LARGE", 413],
    ["upstream outage", 503, "PROVIDER_UNAVAILABLE", 503],
  ];
  for (const [label, status, code, httpStatus] of cases) {
    await context.test(label, async () => {
      const provider = createCloudflareWorkersAiProvider({
        accountId: "account",
        apiToken: "never-included-in-errors",
        fetchImplementation: async () => new Response("private upstream body", { status }),
      });
      await assert.rejects(provider.generate({ model }), (error) =>
        error.code === code && error.httpStatus === httpStatus &&
        !error.message.includes("private upstream body") &&
        !error.message.includes("never-included-in-errors"));
    });
  }

  const rejectedPayloadProvider = createCloudflareWorkersAiProvider({
    accountId: "account",
    apiToken: "never-included-in-errors",
    fetchImplementation: async () => new Response(JSON.stringify({
      success: false,
      errors: [{ code: 1234, message: "private provider diagnostic" }],
    }), { status: 200 }),
  });
  await assert.rejects(rejectedPayloadProvider.generate({ model }), (error) =>
    error.code === "PROVIDER_REJECTED_REQUEST" &&
    error.details.providerCodes[0] === 1234 &&
    !error.message.includes("private provider diagnostic"));

  const networkProvider = createCloudflareWorkersAiProvider({
    accountId: "account",
    apiToken: "never-included-in-errors",
    fetchImplementation: async () => { throw new TypeError("private network diagnostic"); },
  });
  await assert.rejects(networkProvider.generate({ model }), (error) =>
    error.code === "PROVIDER_NETWORK_ERROR" &&
    !error.message.includes("private network diagnostic") &&
    !error.message.includes("never-included-in-errors"));
});
