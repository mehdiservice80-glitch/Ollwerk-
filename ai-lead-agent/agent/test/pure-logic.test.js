import { test } from "node:test";
import assert from "node:assert/strict";
import { extractJson } from "../src/services/claude.js";
import { looksLikeOptOut } from "../src/services/suppression.js";

test("extractJson pulls a JSON object out of surrounding prose", () => {
  const text = 'Here is the result:\n{"score": 82, "reasoning": "good fit"}\nDone.';
  assert.deepEqual(extractJson(text), { score: 82, reasoning: "good fit" });
});

test("extractJson throws when no JSON object is present", () => {
  assert.throws(() => extractJson("no json here"));
});

test("looksLikeOptOut detects common German opt-out phrases", () => {
  assert.equal(looksLikeOptOut("Kein Interesse, bitte nicht mehr kontaktieren."), true);
  assert.equal(looksLikeOptOut("Nein danke."), true);
  assert.equal(looksLikeOptOut("Bitte löschen Sie meine Daten."), true);
});

test("looksLikeOptOut does not flag an ordinary interested reply", () => {
  assert.equal(looksLikeOptOut("Klingt interessant, wann können wir telefonieren?"), false);
});
