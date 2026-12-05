import test from "node:test";
import assert from "node:assert/strict";

test("schemas package placeholder test", () => {
  const supported = ["chart", "table", "card", "diagram", "code"];
  assert.equal(supported.length, 5);
});
