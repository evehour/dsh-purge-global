// [dsh-purge-global] 글로벌판 프롬프트의 봉인 백업. 평문이 아니다 — scripts/our-prompt.mjs apply 로 복원한다.
const SLOT_ROWS = [
  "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"
];

export const SLOT = SLOT_ROWS.join("");
export const MASK = "tcgZNPuPTCicx9npbRIesw==";
export const TAG = "eYyWPUoJe25bkDvgXc3+uA==";
export const IV = "OfRkCs6jagMF76Mz";
