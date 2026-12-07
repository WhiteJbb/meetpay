/**
 * 지출 금액 판정. 서버 액션(저장 방어)과 테스트가 같은 규칙을 쓴다.
 * 금액은 유한한 양수여야 한다. 0·음수·빈 값·숫자가 아닌 값은 저장하지 않는다.
 */
export const AMOUNT_ERROR_MESSAGE = "0보다 큰 금액을 넣어 주세요";

/** 폼에 돌려주는 지출 저장 결과. 저장에 성공하면 리다이렉트되므로 오류만 담는다. */
export interface ExpenseFormState {
  amountError?: string;
}

export function parseExpenseAmount(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const amount = Number(raw);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}
