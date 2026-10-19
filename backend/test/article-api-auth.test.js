import assert from "node:assert/strict";
import test from "node:test";
import { createArticleApiAuth } from "../src/middleware/articleApiAuth.js";

function responseProbe() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("article API authorization fails closed when its backend token is not configured", () => {
  const authorize = createArticleApiAuth({ token: "" });
  const response = responseProbe();
  let nextCalled = false;
  authorize(
    { get: () => "Bearer some-token" },
    response,
    () => {
      nextCalled = true;
    },
  );
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.error.code, "ARTICLE_API_AUTH_NOT_CONFIGURED");
  assert.equal(nextCalled, false);
});

test("article API authorization requires an exact bearer token without logging it", () => {
  const token = "private-test-token";
  const authorize = createArticleApiAuth({ token });
  const wrongResponse = responseProbe();
  authorize({ get: () => "Bearer wrong-token" }, wrongResponse, () => assert.fail());
  assert.equal(wrongResponse.statusCode, 401);
  assert.doesNotMatch(JSON.stringify(wrongResponse.body), /private-test-token/);

  const acceptedResponse = responseProbe();
  let nextCalled = false;
  authorize(
    { get: () => `Bearer ${token}` },
    acceptedResponse,
    () => {
      nextCalled = true;
    },
  );
  assert.equal(nextCalled, true);
  assert.equal(acceptedResponse.statusCode, null);
});
