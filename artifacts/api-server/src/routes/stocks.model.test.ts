import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./stocks.ts", import.meta.url), "utf8");

test("stock, ETF, and commodity analyses use the benchmarked Terra model", () => {
  assert.match(source, /const OPENAI_ANALYSIS_MODEL = "gpt-6\.1-terra"/);
  assert.equal((source.match(/model: OPENAI_ANALYSIS_MODEL/g) ?? []).length, 3);
  assert.equal((source.match(/model: OPENAI_TEXT_MODEL/g) ?? []).length, 2);
  assert.doesNotMatch(source, /gpt-4o-mini/);
});

test("newer OpenAI chat models receive supported completion options", () => {
  assert.doesNotMatch(source, /max_tokens:|temperature:/);
  assert.equal((source.match(/max_completion_tokens: 8192/g) ?? []).length, 3);
});
