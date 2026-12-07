// 지출 금액 0 안내 회귀 (task-20261207-002). Node 내장 기능만 사용:
//   node --experimental-vm-modules --test tests/expense-amount.test.mjs
// 실제 src/lib/expenseAmount.ts와 실제 src/app/actions.ts(createExpense/updateExpense)를
// 가짜 prisma·redirect·파일 쓰기로 실행해, 잘못된 금액이면 DB·영수증 저장 없이 폼 상태를
// 돌려주는지 확인한다. 폼 배선은 소스 검사로, 실제 입력 유지는 scripts/expense-amount-qa.mjs가 맡는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const amountSource = read("../src/lib/expenseAmount.ts");
const currencySource = read("../src/lib/currency.ts");
const actionsSource = read("../src/app/actions.ts");
const formSource = read("../src/components/ExpenseForm.tsx");
const squash = (s) => s.replace(/\s+/g, " ");

async function load(source, modules = {}) {
  const mod = new SourceTextModule(stripTypeScriptTypes(source));
  await mod.link((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), `Unexpected import: ${specifier}`);
    return modules[specifier];
  });
  await mod.evaluate();
  return mod;
}

async function synthetic(exports) {
  const mod = new SyntheticModule(Object.keys(exports), function () {
    for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
  });
  await mod.link(() => {});
  await mod.evaluate();
  return mod;
}

const amountMod = await load(amountSource);
const { parseExpenseAmount, AMOUNT_ERROR_MESSAGE } = amountMod.namespace;

test("안내 문구는 계약 문구 그대로", () => {
  assert.equal(AMOUNT_ERROR_MESSAGE, "0보다 큰 금액을 넣어 주세요");
});

test("금액 판정 경계: 0·음수·빈 값·숫자 아님·무한대는 거부, 양수는 통과", () => {
  for (const raw of ["0", "0.00", "-0", "-1", "-0.01", "", "   ", "abc", "1e400", "Infinity", "NaN", null, undefined]) {
    assert.equal(parseExpenseAmount(raw), null, `거부해야 함: ${JSON.stringify(raw)}`);
  }
  assert.equal(parseExpenseAmount("12000"), 12000);
  assert.equal(parseExpenseAmount("0.01"), 0.01);
  assert.equal(parseExpenseAmount(" 500 "), 500);
  assert.equal(parseExpenseAmount("99999999999"), 99999999999);
});

test("FormData의 File 값(문자열 아님)은 금액으로 받지 않는다", () => {
  assert.equal(parseExpenseAmount(new File(["12000"], "a.txt")), null);
});

// ── 서버 액션: 가짜 의존성 ──────────────────────────────────────
const calls = [];
class Redirect extends Error {}
const fakePrisma = {
  expense: {
    create: async (args) => (calls.push(["expense.create", args]), { id: "e1" }),
    update: async (args) => (calls.push(["expense.update", args]), { id: "e1" }),
    delete: async (args) => (calls.push(["expense.delete", args]), {}),
  },
  expenseShare: { deleteMany: (args) => (calls.push(["expenseShare.deleteMany", args]), {}) },
  $transaction: async (ops) => (calls.push(["$transaction", ops.length]), ops),
};
const actionsMod = await load(actionsSource.replace(/^"use server";/, ""), {
  crypto: await synthetic({ randomUUID: () => "uuid" }),
  "fs/promises": await synthetic({
    mkdir: async () => calls.push(["mkdir"]),
    writeFile: async (p) => calls.push(["writeFile", p]),
  }),
  path: await synthetic({ default: { join: (...p) => p.join("/"), extname: (n) => n.slice(n.lastIndexOf(".")) } }),
  "next/navigation": await synthetic({
    redirect: (url) => {
      calls.push(["redirect", url]);
      throw new Redirect(url);
    },
  }),
  "@/lib/prisma": await synthetic({ prisma: fakePrisma }),
  "@/lib/group": await synthetic({
    calculateExpiresAt: () => new Date(),
    getActiveGroupById: async (id) => (id === "g1" ? { id: "g1" } : null),
  }),
  "@/lib/currency": await load(currencySource),
  "@/lib/expenseAmount": amountMod,
});
const { createExpense, updateExpense } = actionsMod.namespace;

function form({ amount, continueAdding = false, receipt = true } = {}) {
  const fd = new FormData();
  fd.set("title", "저녁 식사");
  fd.set("amount", amount);
  fd.set("currency", "JPY");
  fd.set("date", "2026-12-01");
  fd.set("payerId", "p1");
  fd.append("shareParticipantIds", "p1");
  fd.append("shareParticipantIds", "p2");
  if (receipt) fd.set("receipt", new File(["img"], "r.png", { type: "image/png" }));
  if (continueAdding) fd.set("continueAdding", "1");
  return fd;
}

test("추가: 금액 0이면 안내 상태를 돌려주고 지출 생성·영수증 저장·이동 없음", async () => {
  for (const amount of ["0", "-5", ""]) {
    calls.length = 0;
    const state = await createExpense("g1", {}, form({ amount }));
    assert.deepEqual(state, { amountError: AMOUNT_ERROR_MESSAGE });
    assert.deepEqual(calls, [], `부작용 없음: ${amount}`);
  }
  calls.length = 0;
  assert.deepEqual(await createExpense("g1", {}, form({ amount: "0", continueAdding: true })), {
    amountError: AMOUNT_ERROR_MESSAGE,
  });
  assert.deepEqual(calls, []);
});

test("수정: 금액 0이면 기존 지출 변경·분담 삭제 없음", async () => {
  calls.length = 0;
  const state = await updateExpense("g1", "e1", { amountError: AMOUNT_ERROR_MESSAGE }, form({ amount: "0" }));
  assert.deepEqual(state, { amountError: AMOUNT_ERROR_MESSAGE });
  assert.deepEqual(calls, []);
});

test("추가: 12000으로 고치면 나머지 입력 그대로 저장, 계속 추가는 기존 주소로 이동", async () => {
  calls.length = 0;
  await assert.rejects(createExpense("g1", { amountError: AMOUNT_ERROR_MESSAGE }, form({ amount: "12000" })), Redirect);
  const create = calls.find(([k]) => k === "expense.create")[1].data;
  assert.equal(create.amount, 12000);
  assert.equal(create.title, "저녁 식사");
  assert.equal(create.currency, "JPY");
  assert.equal(create.payerId, "p1");
  assert.equal(create.date.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(create.receiptUrl, "/uploads/receipts/uuid.png");
  assert.deepEqual(create.shares.create, [{ participantId: "p1" }, { participantId: "p2" }]);
  assert.deepEqual(calls.at(-1), ["redirect", "/groups/g1"]);

  calls.length = 0;
  await assert.rejects(createExpense("g1", {}, form({ amount: "12000", continueAdding: true })), Redirect);
  assert.deepEqual(calls.at(-1), ["redirect", "/groups/g1/expenses/new?added=1"]);
});

test("수정: 12000으로 고치면 업데이트 실행", async () => {
  calls.length = 0;
  await assert.rejects(updateExpense("g1", "e1", {}, form({ amount: "12000", receipt: false })), Redirect);
  assert.ok(calls.some(([k]) => k === "expense.update"));
  assert.ok(!calls.some(([k]) => k === "writeFile"));
  assert.deepEqual(calls.at(-1), ["redirect", "/groups/g1"]);
});

test("금액 외 기존 검증은 그대로 던진다", async () => {
  const fd = form({ amount: "12000" });
  fd.set("title", " ");
  await assert.rejects(createExpense("g1", {}, fd), /항목명/);
  await assert.rejects(createExpense("nope", {}, form({ amount: "0" })), /모임을 찾을 수 없습니다/);
});

test("폼 배선: useActionState, 초기화 없는 제출, 금액 필드와 안내 연결", () => {
  const src = squash(formSource);
  assert.match(src, /useActionState\(action, \{\}\)/);
  assert.match(src, /e\.preventDefault\(\);/);
  assert.match(src, /new FormData\(e\.currentTarget, submitter\)/);
  assert.match(src, /startTransition\(\(\) => formAction\(formData\)\)/);
  assert.match(src, /aria-invalid=\{amountError \? true : undefined\}/);
  assert.match(src, /aria-describedby=\{amountError \? amountErrorId : undefined\}/);
  assert.match(src, /<p id=\{amountErrorId\}/);
});
