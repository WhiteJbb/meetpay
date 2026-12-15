#!/usr/bin/env node
// 지출 금액 0 안내 브라우저 QA (task-20261207-002).
//
// 반드시 격리된 QA DB로 띄운 서버에만 실행한다. 가상의 테스트 모임/참여자를 UI로 만들고,
// 같은 QA DB 파일을 읽기 전용으로 열어 저장 여부를 확인한다.
//   mkdir -p /tmp/meetpay-qa
//   DATABASE_URL=file:/tmp/meetpay-qa/qa.db npx prisma migrate deploy
//   DATABASE_URL=file:/tmp/meetpay-qa/qa.db npm run dev -- --webpack -H 127.0.0.1 -p 3106
//   QA_DB=/tmp/meetpay-qa/qa.db BASE_URL=http://127.0.0.1:3106 OUT_DIR=/work/out/captures \
//     node scripts/expense-amount-qa.mjs
//
// 확인 항목: 추가·수정·저장 후 계속 추가에서 금액 0 저장 시 같은 폼에 안내, 오류 화면 없음,
// 항목명·금액·통화·지출일·지출자·분담 대상·영수증 선택 유지, DB 무변경, 금액 필드 포커스와
// aria 연결, 금액 수정 시 안내 감춤, 12000으로 다시 저장 시 입력대로 저장, 계속 추가 후 폼 초기화,
// 390px 가로 넘침 없음, 1440/390 × light/dark 캡처.
// 종료 코드: 0 전체 통과, 1 실패 있음, 2 루프백이 아닌 주소 거부.
import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:3106";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(BASE_URL).hostname)) {
  console.error(`Refusing non-loopback BASE_URL ${BASE_URL}`);
  process.exit(2);
}
const QA_DB = process.env.QA_DB ?? "/tmp/meetpay-qa/qa.db";
if (path.resolve(QA_DB) === path.resolve("dev.db")) {
  console.error("Refusing to read the project dev.db; use an isolated QA DB");
  process.exit(2);
}
const OUT_DIR = process.env.OUT_DIR ?? "/tmp/meetpay-qa/captures";
mkdirSync(OUT_DIR, { recursive: true });
const db = new Database(QA_DB, { readonly: true, fileMustExist: true });

const MESSAGE = "0보다 큰 금액을 넣어 주세요";
const RECEIPT = { name: "qa-receipt.png", mimeType: "image/png", buffer: Buffer.from("89504e470d0a1a0a", "hex") };
const failures = [];
function check(name, ok, detail) {
  if (!ok) failures.push(name);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

const expensesOf = (groupId) =>
  db
    .prepare(
      `SELECT e.id, e.title, e.amount, e.currency, e.payerId, e.date, e.receiptUrl,
              (SELECT group_concat(participantId) FROM (SELECT participantId FROM ExpenseShare s
                 WHERE s.expenseId = e.id ORDER BY participantId)) AS shares
       FROM Expense e WHERE e.groupId = ? ORDER BY e.createdAt`
    )
    .all(groupId);

const browser = await chromium.launch();

async function newPage({ width = 1440, scheme = "dark" } = {}) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme });
  return { context, page: await context.newPage() };
}

async function createGroup(page, name) {
  await page.goto(`${BASE_URL}/groups/new`);
  await page.locator('input[name="name"]').fill(name);
  await page.getByRole("button", { name: "+ 참여자 추가" }).click();
  for (const [i, n] of ["가람", "나래", "다온"].entries()) {
    await page.locator('input[name="participantName"]').nth(i).fill(n);
  }
  await page.getByRole("button", { name: "모임 만들기" }).click();
  await page.waitForURL((u) => /^\/groups\/(?!new)[^/]+$/.test(u.pathname));
  const groupId = new URL(page.url()).pathname.split("/").pop();
  const people = Object.fromEntries(
    db.prepare("SELECT name, id FROM Participant WHERE groupId = ?").all(groupId).map((p) => [p.name, p.id])
  );
  return { groupId, people };
}

const shareBox = (page, name) => page.locator("label", { hasText: name }).locator('input[name="shareParticipantIds"]');

async function readForm(page) {
  return {
    title: await page.locator('input[name="title"]').inputValue(),
    amount: await page.locator('input[name="amount"]').inputValue(),
    currency: await page.locator('select[name="currency"]').inputValue(),
    date: await page.locator('input[name="date"]').inputValue(),
    payer: await page.locator('select[name="payerId"] option:checked').textContent(),
    // 라벨 글자에는 아바타 첫 글자가 섞이므로 참여자 id로 비교한다
    shares: await page.locator('input[name="shareParticipantIds"]:checked').evaluateAll((els) => els.map((el) => el.value).sort()),
    receipt: await page.locator('input[name="receipt"]').evaluate((el) => [...el.files].map((f) => f.name)),
  };
}

async function expectAmountNotice(page, tag, expected, urlBefore) {
  const notice = page.getByText(MESSAGE, { exact: true });
  await notice.waitFor({ timeout: 10_000 }).catch(() => {});
  check(`${tag}: 같은 폼 안에 안내 표시`, await notice.isVisible());
  check(`${tag}: 오류 화면으로 이동하지 않음`, page.url() === urlBefore && (await page.locator('form:has(input[name="amount"])').isVisible()), page.url());
  const amount = page.locator('input[name="amount"]');
  const describedBy = await amount.getAttribute("aria-describedby");
  check(`${tag}: 금액 입력 aria-invalid`, (await amount.getAttribute("aria-invalid")) === "true");
  check(
    `${tag}: aria-describedby가 안내 문구를 가리킴`,
    describedBy && (await page.locator(`[id="${describedBy}"]`).textContent()) === MESSAGE,
    describedBy
  );
  check(`${tag}: 금액 입력으로 포커스 이동`, await amount.evaluate((el) => el === document.activeElement));
  const now = await readForm(page);
  check(`${tag}: 입력·파일 선택 유지`, JSON.stringify(now) === JSON.stringify(expected), { now, expected });
}

async function noOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

try {
  // ── AC-1, AC-3: 지출 추가 ─────────────────────────────────────
  {
    const { context, page } = await newPage();
    const { groupId, people } = await createGroup(page, "QA 금액 안내 모임");
    const newUrl = `${BASE_URL}/groups/${groupId}/expenses/new`;
    await page.goto(newUrl);
    await page.locator('input[name="title"]').fill("료칸 저녁");
    await page.locator('select[name="currency"]').selectOption("JPY");
    await page.locator('input[name="amount"]').fill("0");
    await page.locator('input[name="date"]').fill("2026-11-28");
    await page.locator('select[name="payerId"]').selectOption({ label: "나래" });
    await shareBox(page, "다온").uncheck({ force: true });
    await page.locator('input[name="receipt"]').setInputFiles(RECEIPT);
    const filled = await readForm(page);
    check("추가: 준비한 입력 확인", filled.shares.join() === [people["가람"], people["나래"]].sort().join() && filled.receipt[0] === RECEIPT.name, filled);

    await page.getByRole("button", { name: "지출 등록", exact: true }).click();
    await expectAmountNotice(page, "추가 0원", filled, newUrl);
    check("추가 0원: 지출 생성 없음", expensesOf(groupId).length === 0);

    // 같은 0원으로 다시 눌러도 안내 유지
    await page.getByRole("button", { name: "지출 등록", exact: true }).click();
    await page.waitForTimeout(800);
    await expectAmountNotice(page, "추가 0원 재시도", filled, newUrl);
    check("추가 0원 재시도: 지출 생성 없음", expensesOf(groupId).length === 0);

    await page.locator('input[name="amount"]').fill("1");
    check("추가: 금액을 고치면 안내 감춤", (await page.getByText(MESSAGE, { exact: true }).count()) === 0);
    check("추가: 안내 감춘 뒤 aria-invalid 해제", (await page.locator('input[name="amount"]').getAttribute("aria-invalid")) === null);

    await page.locator('input[name="amount"]').fill("12000");
    await page.getByRole("button", { name: "지출 등록", exact: true }).click();
    await page.waitForURL(`${BASE_URL}/groups/${groupId}`);
    const rows = expensesOf(groupId);
    const e = rows[0];
    check(
      "추가 12000: 입력한 내용대로 저장",
      rows.length === 1 &&
        e.title === "료칸 저녁" &&
        e.amount === 12000 &&
        e.currency === "JPY" &&
        e.payerId === people["나래"] &&
        new Date(e.date).toISOString().startsWith("2026-11-28") &&
        /^\/uploads\/receipts\/.+\.png$/.test(e.receiptUrl ?? "") &&
        e.shares === [people["가람"], people["나래"]].sort().join(),
      rows
    );

    // ── AC-3: 저장 후 계속 추가 ──
    await page.goto(newUrl);
    await page.locator('input[name="title"]').fill("편의점");
    await page.locator('input[name="amount"]').fill("0");
    await page.locator('select[name="payerId"]').selectOption({ label: "가람" });
    await shareBox(page, "가람").uncheck({ force: true });
    await page.locator('input[name="receipt"]').setInputFiles(RECEIPT);
    const cont = await readForm(page);
    await page.getByRole("button", { name: "저장 후 계속 추가" }).click();
    await expectAmountNotice(page, "계속 추가 0원", cont, newUrl);
    check("계속 추가 0원: 지출 생성 없음", expensesOf(groupId).length === 1);

    await page.locator('input[name="amount"]').fill("12000");
    await page.getByRole("button", { name: "저장 후 계속 추가" }).click();
    await page.waitForURL(/\/expenses\/new\?added=1$/);
    await page.getByText("지출이 저장되었어요. 이어서 다음 지출을 입력하세요.").waitFor();
    await page.waitForFunction(() => document.querySelector('input[name="title"]').value === "", null, { timeout: 10_000 }).catch(() => {});
    const after = await readForm(page);
    const saved = expensesOf(groupId).at(-1);
    check(
      "계속 추가 12000: 저장되고 같은 추가 화면으로",
      expensesOf(groupId).length === 2 && saved.title === "편의점" && saved.amount === 12000 && saved.shares === [people["나래"], people["다온"]].sort().join(),
      saved
    );
    check(
      "계속 추가 12000: 기존처럼 폼이 새로 비워짐",
      after.title === "" && after.amount === "" && after.shares.length === 3 && after.receipt.length === 0,
      after
    );
    check("계속 추가 후: 이전 안내 없음", (await page.getByText(MESSAGE, { exact: true }).count()) === 0);
    await context.close();

    // ── AC-2, AC-3: 지출 수정 ─────────────────────────────────────
    const edit = await newPage();
    const editUrl = `${BASE_URL}/groups/${groupId}/expenses/${e.id}`;
    const before = expensesOf(groupId).find((r) => r.id === e.id);
    await edit.page.goto(editUrl);
    await edit.page.locator('input[name="title"]').fill("료칸 저녁 (수정)");
    await shareBox(edit.page, "다온").check({ force: true });
    await shareBox(edit.page, "가람").uncheck({ force: true });
    await edit.page.locator('input[name="amount"]').fill("0");
    const editFilled = await readForm(edit.page);
    await edit.page.getByRole("button", { name: "수정 저장" }).click();
    await expectAmountNotice(edit.page, "수정 0원", editFilled, editUrl);
    check(
      "수정 0원: 기존 저장 데이터 그대로",
      JSON.stringify(expensesOf(groupId).find((r) => r.id === e.id)) === JSON.stringify(before)
    );
    check("수정 0원: 삭제 버튼 유지", await edit.page.getByRole("button", { name: "삭제" }).isVisible());

    await edit.page.locator('input[name="amount"]').fill("12000");
    await edit.page.getByRole("button", { name: "수정 저장" }).click();
    await edit.page.waitForURL(`${BASE_URL}/groups/${groupId}`);
    const updated = expensesOf(groupId).find((r) => r.id === e.id);
    check(
      "수정 12000: 바꾼 항목명·분담 대상으로 저장, 나머지 유지",
      updated.title === "료칸 저녁 (수정)" &&
        updated.amount === 12000 &&
        updated.currency === "JPY" &&
        updated.payerId === people["나래"] &&
        updated.receiptUrl === before.receiptUrl &&
        updated.shares === [people["나래"], people["다온"]].sort().join(),
      updated
    );
    await edit.context.close();

    // ── AC-4: 화면 캡처(1440/390 × light/dark), 넘침 ──────────────
    for (const width of [1440, 390]) {
      for (const scheme of ["light", "dark"]) {
        const tag = `${width}-${scheme}`;
        const shots = [
          ["expense-new-amount-error", newUrl, "지출 등록"],
          ["expense-edit-amount-error", editUrl, "수정 저장"],
        ];
        for (const [name, url, label] of shots) {
          const { context: c, page: p } = await newPage({ width, scheme });
          await p.goto(url);
          if (name === "expense-new-amount-error") {
            await p.locator('input[name="title"]').fill("료칸 저녁");
            await p.locator('select[name="currency"]').selectOption("JPY");
            await p.locator('select[name="payerId"]').selectOption({ label: "나래" });
            await p.locator('input[name="receipt"]').setInputFiles(RECEIPT);
          }
          await p.locator('input[name="amount"]').fill("0");
          await p.getByRole("button", { name: label, exact: true }).click();
          await p.getByText(MESSAGE, { exact: true }).waitFor();
          await p.waitForTimeout(400);
          check(`${name} ${tag}: 가로 넘침 없음`, await noOverflow(p));
          const box = await p.getByText(MESSAGE, { exact: true }).boundingBox();
          check(`${name} ${tag}: 안내가 화면 폭 안`, box && box.x >= 0 && box.x + box.width <= width, box);
          const fit = await p.evaluate(() => {
            const form = document.querySelector("form:has(input[name=amount])").getBoundingClientRect();
            const sel = document.querySelector('select[name="currency"]').getBoundingClientRect();
            return { formRight: form.right, selectRight: sel.right };
          });
          check(`${name} ${tag}: 통화 선택이 카드 안`, fit.selectRight <= fit.formRight - 16, fit);
          await p.screenshot({ path: path.join(OUT_DIR, `${name}-${tag}.png`), fullPage: true });
          await c.close();
        }
      }
    }
    check("QA 후 지출 수: 2건(0원 저장은 하나도 없음)", expensesOf(groupId).length === 2 && expensesOf(groupId).every((r) => r.amount > 0));
  }
} catch (err) {
  failures.push(String(err));
  console.error(err);
} finally {
  await browser.close();
  db.close();
}

console.log(failures.length ? `\n${failures.length} FAILED` : "\nALL PASS");
process.exit(failures.length ? 1 : 0);
