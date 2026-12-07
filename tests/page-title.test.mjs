import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// Run the real helper source with framework/Prisma imports stubbed out.
const source = stripTypeScriptTypes(read("../src/lib/pageTitle.ts"))
  .replace(/^import .*$/gm, "")
  .replace(/export /g, "");
const lookups = [];
const mod = new Function(
  "connection",
  "prisma",
  `${source}; return { composePageTitle, activeGroupName, getGroupNameForTitle, MISSING_GROUP_TITLE, APP_TITLE };`
)(async () => {}, {
  group: {
    findUnique: async (args) => {
      lookups.push(args);
      return globalThis.__group ?? null;
    },
  },
});

test("화면 이름과 모임 이름을 합친다", () => {
  assert.equal(mod.composePageTitle("지출 추가", "주말 여행"), "지출 추가 · 주말 여행");
  assert.equal(mod.composePageTitle(null, "주말 여행"), "주말 여행");
  assert.equal(mod.composePageTitle("정산 결과", "  제주  "), "정산 결과 · 제주");
});

test("모임 이름이 비어 있으면 화면 이름만, 둘 다 없으면 앱 이름", () => {
  assert.equal(mod.composePageTitle("정산 결과", "   "), "정산 결과");
  assert.equal(mod.composePageTitle(null, ""), mod.APP_TITLE);
});

test("없는 모임은 이름·undefined 없이 안내 제목", () => {
  const t = mod.composePageTitle("지출 수정", null);
  assert.equal(t, mod.MISSING_GROUP_TITLE);
  assert.ok(!t.includes("undefined") && !t.includes("null"));
});

test("만료 경계: 만료 시각이 지난 모임만 이름을 숨긴다", () => {
  const now = Date.parse("2026-12-07T00:00:00Z");
  assert.equal(mod.activeGroupName({ name: "A", expiresAt: new Date(now) }, now), "A");
  assert.equal(mod.activeGroupName({ name: "A", expiresAt: new Date(now - 1) }, now), null);
  assert.equal(mod.activeGroupName(null, now), null);
});

test("제목 조회는 읽기 전용(삭제 없음)이고 이름·만료만 고른다", async () => {
  globalThis.__group = { name: "B", expiresAt: new Date(Date.now() - 1000) };
  assert.equal(await mod.getGroupNameForTitle("x"), null);
  assert.deepEqual(lookups.at(-1).select, { name: true, expiresAt: true });
  assert.ok(!/delete|update/.test(read("../src/lib/pageTitle.ts")));
});

test("모든 화면이 제목을 제공한다", () => {
  const pages = {
    "../src/app/groups/new/layout.tsx": "모임 만들기",
    "../src/app/groups/[id]/settlement/page.tsx": '"정산 결과"',
    "../src/app/r/[token]/page.tsx": '"정산 결과"',
    "../src/app/groups/[id]/expenses/new/page.tsx": '"지출 추가"',
    "../src/app/groups/[id]/expenses/[expenseId]/page.tsx": '"지출 수정"',
  };
  for (const [p, label] of Object.entries(pages)) assert.ok(read(p).includes(label), p);
  assert.ok(read("../src/app/groups/[id]/page.tsx").includes("generateMetadata"));
});
