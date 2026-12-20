import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { blankLedger, createCsv, importDate, listVendors, normalizeImport, readLedger, splitOverlap, vendorStatus, withdrawalReport } from '../site/records.js';
import { findHeaderRow, reconcileBankWithdrawals, suggestColumns } from '../site/import-layout.js';
import { parseCsv, readWorkbook } from '../site/workbook.js';
import { makePinVerifier, verifyPin } from '../site/pin-lock.js';

test('PIN 설정은 여섯 자리의 선행 0을 보존하고 올바른 PIN만 받아들인다', async () => {
  const syntheticPin = '029846';
  const verifier = await makePinVerifier(syntheticPin);
  assert.match(verifier, /^v1:[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.equal(await verifyPin(syntheticPin, verifier), true);
  assert.equal(await verifyPin('029847', verifier), false);
  assert.equal(await verifyPin(syntheticPin, 'invalid verifier'), false);
  assert.notEqual(await makePinVerifier(syntheticPin), verifier);
  await assert.rejects(makePinVerifier('29846'));
});

test('CSV 가져오기에서 쉼표, 원 단위, 물리적 행 번호를 처리한다', async () => {
  const file = new File(['거래일,입금자,입금,출금,적요\r\n2026.01.03,꽃집A,"1,100",,"꽃, 배송"\r\n2026-02-02,업체B,,200,재료\n2026-02-30,꽃집A,300,,오류'], '거래.csv');
  const workbook = await readWorkbook(file);
  const rows = await workbook.sheets[0].read();
  const result = normalizeImport(rows.slice(1), { date: 0, vendor: 1, deposit: 2, withdrawal: 3, memo: 4 });
  assert.deepEqual(result.records.map(({ date, deposit, withdrawal, memo }) => [date, deposit, withdrawal, memo]), [
    ['2026-01-03', 1100, 0, '꽃, 배송'],
    ['2026-02-02', 0, 200, '재료'],
  ]);
  assert.equal(result.issues[0].number, 4);
  assert.equal(parseCsv('a,b\n"first\nline","say ""go"""\n3,4')[2].number, 4);
});

test('엑셀 1900/1904 날짜, 거래 일시와 단일 금액을 처리한다', () => {
  assert.equal(importDate(46023.25), '2026-01-01');
  assert.equal(importDate(1, true), '1904-01-02');
  assert.equal(importDate('2026. 4. 9 16:25:30'), '2026-04-09');
  assert.equal(importDate('20260409'), '2026-04-09');
  assert.throws(() => importDate(60));
  const result = normalizeImport([
    { number: 2, cells: [46023, '꽃집', -1300] },
    { number: 3, cells: [46023, '꽃집', 2100] },
  ], { date: 0, vendor: 1, net: 2 });
  assert.deepEqual(result.records.map(({ deposit, withdrawal }) => [deposit, withdrawal]), [[0, 1300], [2100, 0]]);
});

test('송금한 업체만 마스터에 표시하고 출금 분류와 기간을 명세에 반영한다', () => {
  const outgoing = { id: '1', date: '2026-01-02', vendor: '꽃집A', deposit: 0, withdrawal: 1500, memo: '' };
  const correction = { ...outgoing, id: '2', date: '2026-01-04', withdrawal: -300 };
  const incoming = { ...outgoing, id: '3', date: '2026-01-05', deposit: 1100, withdrawal: 0 };
  const incomingOnly = { ...incoming, id: '4', vendor: '입금만 한 업체' };
  const ledger = { ...blankLedger(), records: [outgoing, correction, incoming, incomingOnly], vendors: { 꽃집a: 'eligible' } };
  assert.equal(splitOverlap([outgoing], [outgoing, outgoing, correction]).fresh.length, 2);
  assert.deepEqual(listVendors(ledger), [{ key: '꽃집a', name: '꽃집A', status: 'eligible', count: 2, total: 1200n }]);
  assert.deepEqual(withdrawalReport(ledger, { vendor: '꽃집a', from: '2026-01-03', eligibleOnly: true }), [correction]);
  assert.deepEqual(withdrawalReport({ ...ledger, vendors: { 꽃집a: 'excluded' } }, { vendor: '꽃집a', eligibleOnly: true }), []);
  assert.deepEqual(withdrawalReport({ ...ledger, vendors: { 꽃집a: 'review' } }, { vendor: '꽃집a', eligibleOnly: true }), []);
  assert.equal(vendorStatus({}, '꽃집a'), 'excluded');
  const csv = createCsv(ledger.records, ledger.vendors);
  assert.equal(csv.match(/발행 대상/g).length, 2);
  assert.deepEqual(readLedger(JSON.stringify(ledger)), ledger);
  assert.throws(() => readLedger(JSON.stringify({ ...ledger, records: [outgoing, outgoing] })));
});

test('CSV에서 스프레드시트 수식으로 해석되는 문자열을 보호한다', () => {
  const csv = createCsv([{ date: '2026-01-03', vendor: '=3*5', memo: ' +1', deposit: 100, withdrawal: 0 }], {});
  assert.ok(csv.includes(`"'=3*5","' +1",100,0`));
});

const context = { Buffer, Uint8Array, ArrayBuffer };
runInNewContext(readFileSync(new URL('../site/xlsx.full.min.js', import.meta.url), 'utf8'), context);
const excel = context.XLSX;

for (const format of ['xls', 'xlsx']) {
  test(format + ' 은행 양식에서 출금 거래를 읽고 출금 요약과 대조한다', async () => {
    const header = ['구분', '거래일자', '출금금액(원)', '입금금액(원)', '거래 후 잔액(원)', '거래내용', '거래기록사항', '거래점', '거래시간', '이체메모', '거래메모'];
    const sheet = excel.utils.aoa_to_sheet([
      ['입출금 거래내역'], [], [], [], [], [], [], [],
      ['입금건수합계', null, '2건', null, null, '입금금액합계', null, '2,000원'],
      ['출금건수합계', null, '2건', null, null, '출금금액합계', null, '300원'],
      [], header,
      ['1', '2026/04/01', 500, null, 1500, '이체', '테스트 꽃집', '', '10:00:00', '', ''],
      ['2', '2026/04/02', -200, null, 1700, '정정', '테스트 꽃집', '', '10:00:00', '', ''],
    ]);
    const workbook = excel.utils.book_new(sheet, 'Sheet0');
    const contents = excel.write(workbook, { type: 'buffer', bookType: format === 'xls' ? 'biff8' : 'xlsx' });
    const source = await readWorkbook(new File([contents], 'bank.' + format), excel);
    const rows = source.sheets[0].read();
    const index = findHeaderRow(rows);
    assert.equal(rows[index].number, 12);
    const columns = suggestColumns(rows[index].cells);
    assert.deepEqual(columns, { date: 1, vendor: 6, deposit: 3, withdrawal: 2, memo: 5 });
    const { records, issues } = normalizeImport(rows.slice(index + 1), columns, source.date1904);
    assert.deepEqual(issues, []);
    assert.deepEqual(records, [
      { date: '2026-04-01', vendor: '테스트 꽃집', memo: '이체', deposit: 0, withdrawal: 500, sourceRow: 13 },
      { date: '2026-04-02', vendor: '테스트 꽃집', memo: '정정', deposit: 0, withdrawal: -200, sourceRow: 14 },
    ]);
    assert.deepEqual(reconcileBankWithdrawals(rows, index, columns, records),
      { count: 2n, total: 300n, expectedCount: 2n, expectedTotal: 300n });
  });
}
