import assert from "node:assert/strict";
import test from "node:test";
import { requireJsonObject } from "../src/db/json.js";

test("database JSON validation retains configurable nested objects", () => {
  const value = { custom: { option: ["caller", 7, true] } };
  assert.deepEqual(requireJsonObject(value, "settings"), value);
});

test("database JSON validation rejects values that are not JSON objects", () => {
  for (const value of [null, [], "settings", 1]) {
    assert.throws(() => requireJsonObject(value, "settings"), TypeError);
  }
});

test("database JSON validation rejects circular values", () => {
  const value = {};
  value.self = value;
  assert.throws(
    () => requireJsonObject(value, "settings"),
    /settings must contain JSON-serializable values/,
  );
});

test("database JSON validation rejects values that serialization would alter", () => {
  assert.throws(
    () => requireJsonObject({ setting: undefined }, "settings"),
    /settings must contain JSON-serializable values/,
  );
  assert.throws(
    () => requireJsonObject({ setting: Number.NaN }, "settings"),
    /settings must contain JSON-serializable values/,
  );
});
