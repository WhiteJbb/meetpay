import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../src/components/ExpenseForm.tsx", import.meta.url), "utf8");
const amountInput = source.match(/<input\s+name="amount"[\s\S]*?\/>/)?.[0] ?? "";

test("금액 칸은 소수점 숫자 키패드를 요청한다", () => {
  assert.match(amountInput, /inputMode="decimal"/);
});

test("금액 칸의 기존 입력 검증은 그대로다", () => {
  assert.match(amountInput, /type="number"/);
  assert.match(amountInput, /step="0\.01"/);
  assert.match(amountInput, /min="0"/);
  assert.match(amountInput, /\brequired\b/);
});
