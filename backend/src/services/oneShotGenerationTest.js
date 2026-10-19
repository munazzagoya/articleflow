export function createOneShotGenerationTestGate() {
  let consumed = false;
  let inFlight = false;

  return {
    isAvailable() {
      return !consumed && !inFlight;
    },
    tryBegin() {
      if (consumed || inFlight) return false;
      inFlight = true;
      return true;
    },
    consume() {
      consumed = true;
    },
    finish() {
      inFlight = false;
    },
  };
}
