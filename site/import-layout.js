import { vendorKey } from './records.js';

const aliases = {
  date: ['거래일자', '거래일', '거래일시', '일자', '날짜', 'date', '거래시간'],
  vendor: ['거래처', '거래처명', '거래기록사항', '받는분', '수취인', '보낸분받는분', '상대방', '상대예금주', '업체명', '입금자', '입금자명', '보낸분', '의뢰인'],
  deposit: ['입금금액원', '입금액원', '입금금액', '입금액', '입금', '입금원', '받은금액', '맡기신금액'],
  withdrawal: ['출금금액원', '출금액원', '출금금액', '출금액', '출금', '출금원', '보낸금액', '찾으신금액'],
  net: [],
  memo: ['거래내용', '적요', '메모', '기재내용', '입출금내용', '비고', '거래메모', '이체메모'],
};
export const importFields = Object.keys(aliases);
const normalize = (cell) => vendorKey(cell).replace(/[^\p{L}\p{N}]/gu, '');

export function suggestColumns(cells) {
  const headers = cells.map(normalize);
  return Object.fromEntries(importFields.flatMap((name) => {
    const label = aliases[name].find((alias) => headers.includes(alias));
    return label === undefined ? [] : [[name, headers.indexOf(label)]];
  }));
}

export function findHeaderRow(rows) {
  const keys = ['date', 'vendor', 'deposit', 'withdrawal'];
  let bestIndex = 0;
  let bestScore = -1;
  rows.forEach(({ cells }, index) => {
    const suggestions = suggestColumns(cells);
    const score = keys.filter((name) => suggestions[name] !== undefined).length;
    if (score > bestScore) {
      bestIndex = index;
      bestScore = score;
    }
  });
  return bestIndex;
}

function reportedValue(rows, label, unit) {
  for (const { cells } of rows) {
    const column = cells.findIndex((cell) => normalize(cell) === label);
    if (column === -1) continue;
    const value = cells.slice(column + 1).find((cell) => String(cell ?? '').trim() !== '');
    const text = String(value ?? '').trim().replaceAll(',', '').replace(/\s+/gu, '');
    if (new RegExp('^\\d+' + unit + '?$').test(text)) return BigInt(text.replace(unit, ''));
  }
  return null;
}

export function reconcileBankWithdrawals(sheet, headerIndex, chosen, records) {
  const headers = sheet[headerIndex]?.cells.map(normalize) ?? [];
  if (headers[chosen.date] !== '거래일자' || headers[chosen.vendor] !== '거래기록사항' ||
    headers[chosen.withdrawal] !== '출금금액원') return null;
  const summaryRows = sheet.slice(0, headerIndex);
  const expectedCount = reportedValue(summaryRows, '출금건수합계', '건');
  const expectedTotal = reportedValue(summaryRows, '출금금액합계', '원');
  if (expectedCount === null || expectedTotal === null) return null;
  let count = 0n;
  let total = 0n;
  for (const { withdrawal } of records) {
    if (!withdrawal) continue;
    count += 1n;
    total += BigInt(withdrawal);
  }
  return { expectedCount, expectedTotal, count, total };
}
