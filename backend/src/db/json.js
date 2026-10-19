import { isDeepStrictEqual } from "node:util";

export function requireJsonObject(value, fieldName) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${fieldName} must be a JSON object.`);
  }

  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      throw new TypeError();
    }
    const normalized = JSON.parse(serialized);
    if (!isDeepStrictEqual(value, normalized)) {
      throw new TypeError();
    }
    return normalized;
  } catch (error) {
    throw new TypeError(`${fieldName} must contain JSON-serializable values.`, {
      cause: error,
    });
  }
}
