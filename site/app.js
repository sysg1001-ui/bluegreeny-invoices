import {
  blankLedger, createCsv, listVendors, normalizeImport, readLedger,
  sampleLedger, splitOverlap, statuses, vendorKey, vendorStatus, withdrawalReport, won,
} from './records.js';
import { readWorkbook } from './workbook.js';
import { findHeaderRow, importFields as columns, reconcileBankWithdrawals, suggestColumns } from './import-layout.js';
import { setupPinLock } from './pin-lock.js';

const icons = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2m2-15a3 3 0 0 1 0 6m1 3a4 4 0 0 1 3 4v2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  up: '<path d="M4 17l6-6 4 4 6-8m-6 0h6v6"/>',
  down: '<path d="m4 7 6 6 4-4 6 8m-6 0h6v-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  file: '<path d="M7 3h7l5 5v13H5V5a2 2 0 0 1 2-2Zm7 0v6h5M8 13h8m-8 4h6"/>',
  printer: '<path d="M7 8V3h10v5m-10 9H3V8h18v9h-4m-10-3h10v7H7zm10-3h1"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
document.querySelectorAll('[data-icon]').forEach((element) => {
  element.setAttribute('aria-hidden', 'true');
  element.innerHTML = '<svg viewBox="0 0 24 24" focusable="false">' + icons[element.dataset.icon] + '</svg>';
});

const byId = (id) => document.getElementById(id);
const monthFormat = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', timeZone: 'Asia/Seoul' });
const currentMonth = monthFormat.format(new Date()).match(/\d+/g).join('-');
const scope = new URL('./', location.href).pathname;
const storageKey = 'bluegreeny-bank:v2:' + scope;
const layout = byId('ledger-layout');
const pages = Array.from(document.querySelectorAll('[data-page]'));
const flowButtons = Array.from(document.querySelectorAll('[data-flow]'));
const vendorSortButtons = Array.from(document.querySelectorAll('[data-vendor-sort]'));
const vendorComparators = {
  name: (a, b) => a.name.localeCompare(b.name, 'ko-KR'),
  count: (a, b) => a.count - b.count,
  total: (a, b) => Number(a.total > b.total) - Number(a.total < b.total),
  status: (a, b) => statuses[a.status].localeCompare(statuses[b.status], 'ko-KR'),
};
const importDialog = byId('import-dialog');
const mapping = byId('mapping');
const sourceSheet = byId('source-sheet');
const headerRow = byId('header-row');
const fileInput = byId('transaction-file');
const dataDialog = byId('data-dialog');
let ledger = blankLedger();
let example = sampleLedger(currentMonth);
let snapshot = null;
let demo = false;
let storageError = false;
let flow = 'withdrawal';
let vendorSortKey = 'name';
let vendorSortDirection = 1;
let detailVendorKey = '';
let reportVendors = [];
let reportPeriod = '';
const printVendorKeys = new Set();
let visibleRecords = [];
let ledgerPage = 0;
const ledgerPageSize = 40;
let toastTimer;
let workbook;
let sheetRows = [];
let preview;
let sheetVersion = 0;
let mutating = false;

function node(tag, value, className) {
  const item = document.createElement(tag);
  if (value !== undefined) item.textContent = value;
  if (className) item.className = className;
  return item;
}

function notify(message) {
  const toast = byId('toast');
  clearTimeout(toastTimer);
  toast.hidden = false;
  toast.textContent = message;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 6500);
}

function load() {
  try {
    snapshot = localStorage.getItem(storageKey);
    ledger = snapshot === null ? blankLedger() : readLedger(snapshot);
    storageError = false;
    if (snapshot !== null) demo = false;
  } catch {
    storageError = true;
    notify('장부를 읽을 수 없습니다. 브라우저 저장 설정이나 JSON 백업을 확인해 주세요.');
  }
}

async function save(next, { expected = snapshot, restore = false } = {}) {
  if (mutating) throw new Error('저장 중입니다. 잠시 후 다시 시도해 주세요.');
  mutating = true;
  try {
    const commit = () => {
      if (storageError && !restore) throw new Error('데이터 관리에서 장부를 확인해 주세요.');
      let current;
      try { current = localStorage.getItem(storageKey); }
      catch { throw new Error('브라우저 저장 공간에 접근할 수 없습니다.'); }
      if (current !== expected) {
        load();
        render();
        throw new Error('다른 탭에서 장부를 변경했습니다. 다시 확인해 주세요.');
      }
      const json = JSON.stringify(next);
      try { localStorage.setItem(storageKey, json); }
      catch { throw new Error('저장하지 못했습니다. 브라우저 저장 공간과 설정을 확인해 주세요.'); }
      ledger = next;
      snapshot = json;
      demo = false;
      storageError = false;
    };
    if (navigator.locks) await navigator.locks.request(storageKey, commit);
    else commit();
  } finally {
    mutating = false;
  }
}

function options(select, values) {
  const initial = select.value;
  select.replaceChildren(...values.map(([value, label]) => new Option(label, value)));
  if (values.some(([value]) => value === initial)) select.value = initial;
}

const activeLedger = () => demo ? example : ledger;
const statusFor = (entry) => vendorStatus(activeLedger().vendors, vendorKey(entry.vendor));
const dateText = (date) => date.replaceAll('-', '.');
const amountCell = (amount) => node('td', amount ? won(amount) : '—', 'amount');
const dollar = (id, amount) => { byId(id).textContent = won(amount); };
const badge = (status) => node('span', statuses[status], 'pill ' + status);

function renderLedger() {
  const all = activeLedger().records;
  const period = byId('ledger-period');
  const months = [...new Set(all.map(({ date }) => date.slice(0, 7)))].sort().reverse();
  options(period, [['', '전체 기간'], ...months.map((month) => [month, month.replace('-', '년 ') + '월'])]);
  const selected = period.value;
  const records = all.filter(({ date }) => !selected || date.startsWith(selected + '-'));
  const query = vendorKey(byId('ledger-search').value);
  const status = byId('ledger-status').value;
  let deposits = 0n;
  let withdrawals = 0n;
  let eligible = 0n;
  let eligibleCount = 0;
  let pendingCount = 0;
  for (const entry of records) {
    deposits += BigInt(entry.deposit);
    withdrawals += BigInt(entry.withdrawal);
    if (!entry.withdrawal) continue;
    if (statusFor(entry) === 'eligible') {
      eligible += BigInt(entry.withdrawal);
      eligibleCount += 1;
    }
    if (statusFor(entry) === 'excluded') pendingCount += 1;
  }
  visibleRecords = records.filter((entry) =>
    (!flow || entry[flow] !== 0) && (!status || (entry.withdrawal && statusFor(entry) === status)) &&
    (!query || vendorKey(entry.vendor).includes(query) || vendorKey(entry.memo).includes(query)),
  ).sort((a, b) => b.date.localeCompare(a.date));

  byId('period-label').textContent = selected ? selected.replace('-', '년 ') + '월' : '전체 기간';
  byId('period-count').textContent = '입출금 내역 ' + records.length + '건';
  dollar('deposit-total', deposits);
  dollar('withdrawal-total', withdrawals);
  dollar('eligible-total', eligible);
  byId('eligible-count').textContent = '발행 대상 ' + eligibleCount + '건';
  byId('pending-total').textContent = pendingCount + '건';
  byId('demo-bar').hidden = !demo && (snapshot !== null || storageError);
  byId('demo-bar').querySelector('p').hidden = !demo;
  byId('show-demo').hidden = demo;
  byId('result-count').textContent = visibleRecords.length + '건';
  byId('download-csv').disabled = !visibleRecords.length;
  byId('ledger-empty-text').textContent = !all.length ? '입출금 엑셀을 가져오면 거래가 여기에 표시됩니다.' : '검색 조건에 맞는 거래가 없습니다.';
  byId('ledger-table').hidden = !visibleRecords.length;
  byId('ledger-empty').hidden = Boolean(visibleRecords.length);
  const pageCount = Math.ceil(visibleRecords.length / ledgerPageSize);
  ledgerPage = Math.max(0, Math.min(ledgerPage, pageCount - 1));
  byId('ledger-pagination').hidden = pageCount < 2;
  byId('page-count').textContent = (ledgerPage + 1) + ' / ' + pageCount;
  byId('previous-page').disabled = ledgerPage === 0;
  byId('next-page').disabled = ledgerPage >= pageCount - 1;
  const page = visibleRecords.slice(ledgerPage * ledgerPageSize, (ledgerPage + 1) * ledgerPageSize);
  byId('ledger-rows').replaceChildren(...page.map((entry) => {
    const row = node('tr');
    const vendor = node('td');
    vendor.append(node('strong', entry.vendor || '거래처 미기재'));
    if (entry.memo) vendor.append(node('small', entry.memo));
    const statusCell = node('td');
    statusCell.append(entry.withdrawal ? badge(statusFor(entry)) : node('span', '—', 'muted'));
    row.append(node('td', dateText(entry.date), 'date-cell'), vendor, amountCell(entry.deposit), amountCell(entry.withdrawal), statusCell);
    return row;
  }));
  for (const button of flowButtons) button.setAttribute('aria-pressed', String(button.dataset.flow === flow));
}

function renderVendors(focusKey) {
  const query = vendorKey(byId('vendor-search').value);
  const status = byId('vendor-status').value;
  const vendors = listVendors(activeLedger()).filter((vendor) =>
    (!status || vendor.status === status) && (!query || vendor.key.includes(query)));
  vendors.sort((a, b) => vendorSortDirection * vendorComparators[vendorSortKey](a, b));
  for (const button of vendorSortButtons) {
    const header = button.parentElement;
    if (button.dataset.vendorSort === vendorSortKey) {
      header.setAttribute('aria-sort', vendorSortDirection === 1 ? 'ascending' : 'descending');
    } else {
      header.removeAttribute('aria-sort');
    }
  }
  byId('vendor-count').textContent = vendors.length + '곳';
  byId('vendors-table').hidden = !vendors.length;
  byId('vendors-empty').hidden = Boolean(vendors.length);
  let focus;
  byId('vendor-rows').replaceChildren(...vendors.map((vendor) => {
    const row = node('tr');
    const classification = node('td');
    const label = node('label', undefined, 'grid-check-label');
    const checkbox = node('input', undefined, 'grid-check');
    checkbox.type = 'checkbox';
    checkbox.checked = vendor.status === 'eligible';
    checkbox.setAttribute('aria-label', vendor.name + ' 발행 대상');
    label.append(checkbox, node('span', statuses[vendor.status]));
    if (vendor.key === focusKey) focus = checkbox;
    checkbox.addEventListener('change', async () => {
      const newStatus = checkbox.checked ? 'eligible' : 'excluded';
      const next = { ...activeLedger(), vendors: { ...activeLedger().vendors, [vendor.key]: newStatus } };
      try {
        if (demo) example = next;
        else await save(next);
        render(vendor.key);
        if (!document.activeElement.closest('#page-vendors')) byId('vendor-status').focus();
        notify(vendor.name + ' · ' + statuses[newStatus]);
      } catch (error) {
        checkbox.checked = vendor.status === 'eligible';
        notify(error.message);
      }
    });
    classification.append(label);
    const action = node('td');
    if (vendor.status === 'eligible') {
      const link = node('a', '송금 보기', 'row-link');
      link.href = '#report';
      link.setAttribute('aria-label', vendor.name + ' 송금 보기');
      link.addEventListener('click', () => {
        detailVendorKey = vendor.key;
        renderReportDetail();
      });
      action.append(link);
    }
    row.append(node('th', vendor.name), node('td', vendor.count + '건', 'amount'), amountCell(vendor.total), classification, action);
    row.firstChild.scope = 'row';
    return row;
  }));
  if (focus) focus.focus();
}

function makeReportSheet({ name, records, total }) {
  const sheet = byId('report-sheet-template').content.firstElementChild.cloneNode(true);
  sheet.setAttribute('aria-label', name + ' 송금 명세');
  sheet.querySelector('[data-sheet-name]').textContent = name;
  sheet.querySelector('[data-sheet-period]').textContent = reportPeriod;
  sheet.querySelector('[data-sheet-count]').textContent = records.length + '건';
  sheet.querySelector('[data-sheet-total]').textContent = won(total);
  sheet.querySelector('[data-sheet-table]').hidden = !records.length;
  sheet.querySelector('[data-sheet-empty]').hidden = Boolean(records.length);
  const rows = document.createDocumentFragment();
  records.forEach((record, index) => {
    const row = node('tr');
    row.append(node('td', index + 1), node('td', dateText(record.date), 'date-cell'),
      node('td', record.memo || '—'), amountCell(record.withdrawal));
    rows.append(row);
  });
  sheet.querySelector('[data-sheet-rows]').append(rows);
  return sheet;
}

function renderReportDetail() {
  const vendor = reportVendors.find(({ key }) => key === detailVendorKey);
  for (const button of byId('report-master-rows').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.vendor === detailVendorKey));
  }
  byId('report-detail-empty').hidden = Boolean(vendor);
  const detail = byId('report-detail-content');
  if (vendor) detail.replaceChildren(makeReportSheet(vendor));
  else detail.replaceChildren();
}

function updatePrintSelection() {
  const printable = reportVendors.filter(({ records }) => records.length);
  const selected = printable.filter(({ key }) => printVendorKeys.has(key));
  for (const checkbox of byId('report-master-rows').querySelectorAll('input')) {
    checkbox.checked = !checkbox.disabled && printVendorKeys.has(checkbox.value);
  }
  const all = byId('print-all');
  all.disabled = printable.length === 0;
  all.checked = printable.length > 0 && selected.length === printable.length;
  all.indeterminate = selected.length > 0 && !all.checked;
  byId('print-count').textContent = '인쇄 선택 ' + selected.length + '곳';
  byId('print-report').disabled = selected.length === 0;
  byId('report-print-sheets').replaceChildren(...selected.map(makeReportSheet));
}

function renderReport() {
  const active = activeLedger();
  const from = byId('report-from').value;
  const to = byId('report-to').value;
  const invalidPeriod = Boolean(from && to && from > to);
  byId('report-error').hidden = !invalidPeriod;
  const period = from || to ? (from ? dateText(from) : '첫 거래') + ' ~ ' + (to ? dateText(to) : '마지막 거래') : '전체 기간';
  reportPeriod = demo ? period + ' · 예시 내역' : period;
  reportVendors = listVendors(active)
    .filter(({ status }) => status === 'eligible')
    .map(({ key, name }) => {
      const records = withdrawalReport(active, { vendor: key, from, to, eligibleOnly: true });
      const total = records.reduce((sum, record) => sum + BigInt(record.withdrawal), 0n);
      return { key, name, records, total };
    });

  const available = new Set(reportVendors.filter(({ records }) => invalidPeriod || records.length).map(({ key }) => key));
  for (const key of printVendorKeys) {
    if (!available.has(key)) printVendorKeys.delete(key);
  }
  if (!reportVendors.some(({ key }) => key === detailVendorKey)) detailVendorKey = reportVendors[0]?.key ?? '';
  byId('report-vendor-count').textContent = reportVendors.length + '곳';
  byId('report-master-empty').hidden = reportVendors.length > 0;
  byId('report-master-table').hidden = reportVendors.length === 0;
  byId('report-master-rows').replaceChildren(...reportVendors.map(({ key, name, records, total }) => {
    const row = node('tr');
    const checkbox = node('input', undefined, 'grid-check');
    checkbox.type = 'checkbox';
    checkbox.value = key;
    checkbox.disabled = !records.length;
    checkbox.setAttribute('aria-label', name + ' 인쇄 선택');
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) printVendorKeys.add(key);
      else printVendorKeys.delete(key);
      updatePrintSelection();
    });
    const selection = node('td', undefined, 'check-column');
    selection.append(checkbox);
    const button = node('button', name, 'report-vendor-button');
    button.type = 'button';
    button.dataset.vendor = key;
    button.setAttribute('aria-controls', 'report-detail');
    button.addEventListener('click', () => {
      detailVendorKey = key;
      renderReportDetail();
    });
    const vendorName = node('th');
    vendorName.scope = 'row';
    vendorName.append(button);
    row.append(selection, vendorName, node('td', records.length + '건', 'amount'),
      node('td', records.length ? won(total) : '—', 'amount'));
    return row;
  }));
  renderReportDetail();
  updatePrintSelection();
}

function render(focusVendor) {
  renderLedger();
  renderVendors(focusVendor);
  renderReport();
  byId('backup').disabled = snapshot === null || storageError;
  byId('reset-data').disabled = snapshot === null;
  byId('data-count').textContent = storageError ? '장부를 읽지 못했습니다.' : '저장된 입출금 내역 ' + ledger.records.length + '건';
}

function navigate(focus = false) {
  const requested = location.hash.slice(1);
  const selected = pages.some(({ dataset }) => dataset.page === requested) ? requested : 'ledger';
  for (const link of pages) {
    const current = link.dataset.page === selected;
    byId('page-' + link.dataset.page).hidden = !current;
    if (current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.body.dataset.page = selected;
  if (focus) {
    const title = byId(selected + '-title');
    title.tabIndex = -1;
    title.focus();
  }
}

function showImportError(message = '') {
  const element = byId('import-error');
  element.hidden = !message;
  element.textContent = message;
}

function startMapping() {
  const index = Number(headerRow.value);
  const header = sheetRows[index]?.cells ?? [];
  const headers = Array.from(header, (cell) => String(cell ?? '').trim());
  const fields = Math.max(headers.length, ...sheetRows.slice(index + 1, index + 60).map(({ cells }) => cells.length));
  const suggestions = suggestColumns(headers);
  const values = Array.from({ length: fields }, (_, column) => [
    String(column), (column + 1) + '열 · ' + (headers[column] || '열 이름 없음'),
  ]);
  for (const name of columns) {
    const select = mapping.elements[name];
    options(select, [['', '선택 안 함'], ...values]);
    select.value = suggestions[name] === undefined ? '' : String(suggestions[name]);
  }
  updatePreview(true);
}

async function showSheet() {
  const version = ++sheetVersion;
  mapping.hidden = true;
  try {
    const rows = await workbook.sheets[Number(sourceSheet.value)].read();
    if (version !== sheetVersion) return;
    if (rows.length < 2) throw new Error('열 이름과 거래 내역이 포함된 시트를 선택해 주세요.');
    sheetRows = rows;
    const headers = rows.slice(0, Math.min(50, rows.length - 1));
    options(headerRow, headers.map(({ number, cells }, index) =>
      [String(index), number + '행 · ' + cells.filter((cell) => String(cell).trim()).slice(0, 4).join(' / ').slice(0, 90)]));
    headerRow.value = String(findHeaderRow(headers));
    mapping.hidden = false;
    showImportError();
    startMapping();
  } catch (error) {
    if (version !== sheetVersion) return;
    showImportError(error.message);
    if (workbook.sheets.length > 1) {
      mapping.hidden = false;
      sheetRows = [];
      options(headerRow, []);
      startMapping();
    }
  }
}

function updatePreview(reset = false) {
  if (reset) {
    byId('ack-invalid').checked = false;
    byId('include-overlap').checked = false;
  }
  const chosen = Object.fromEntries(columns.flatMap((name) => {
    const value = mapping.elements[name].value;
    return value === '' ? [] : [[name, Number(value)]];
  }));
  const required = chosen.date !== undefined && chosen.vendor !== undefined &&
    (chosen.deposit !== undefined || chosen.withdrawal !== undefined || chosen.net !== undefined);
  const bothFormats = chosen.net !== undefined && (chosen.deposit !== undefined || chosen.withdrawal !== undefined);
  const distinct = new Set(Object.values(chosen)).size === Object.keys(chosen).length;
  const valid = required && !bothFormats && distinct;
  const headerIndex = Number(headerRow.value);
  preview = valid ? normalizeImport(sheetRows.slice(headerIndex + 1), chosen, workbook.date1904) : { records: [], issues: [] };
  const { records, issues } = preview;
  const { fresh, overlap } = splitOverlap(ledger.records, records);
  const count = fresh.length + (byId('include-overlap').checked ? overlap.length : 0);
  byId('import-summary').textContent = !required ? '거래일, 거래처, 금액 열을 연결해 주세요.' :
    bothFormats ? '입금액·출금액 열과 단일 금액 열 중 한 가지 방식을 선택해 주세요.' :
    !distinct ? '하나의 열을 여러 항목에 연결할 수 없습니다.' :
    '추가 예정 ' + count + '건 · 중복 후보 ' + overlap.length + '건 · 오류 ' + issues.length + '행';
  const comparison = byId('import-reconciliation');
  const summary = valid ? reconcileBankWithdrawals(sheetRows, headerIndex, chosen, records) : null;
  comparison.hidden = !summary;
  if (summary) {
    const { expectedCount, expectedTotal, count, total } = summary;
    const mismatch = count !== expectedCount || total !== expectedTotal;
    comparison.classList.toggle('mismatch', mismatch);
    const number = new Intl.NumberFormat('ko-KR');
    comparison.textContent = mismatch ? '출금 내역의 상단 요약은 ' + number.format(expectedCount) +
      '건 (' + won(expectedTotal) + '), 실제 거래 행은 ' + number.format(count) +
      '건 (' + won(total) + ')입니다. 가져오기는 실제 거래 행을 기준으로 합니다.' :
      '출금 ' + number.format(count) + '건 (' + won(total) + ')이 상단 요약과 일치합니다.';
  }
  byId('skip-invalid').hidden = !issues.length;
  byId('allow-duplicates').hidden = !overlap.length;
  byId('import-issues').hidden = !issues.length;
  byId('import-issue-list').replaceChildren(...issues.slice(0, 30).map(({ number, message }) => node('li', number + '행 · ' + message)));
  if (issues.length > 30) byId('import-issue-list').append(node('li', '외 ' + (issues.length - 30) + '행'));
  byId('import-sample').hidden = !records.length;
  byId('import-rows').replaceChildren(...records.slice(0, 4).map((entry) => {
    const row = node('tr');
    row.append(node('td', dateText(entry.date)), node('td', entry.vendor || '거래처 미기재'),
      amountCell(entry.deposit), amountCell(entry.withdrawal));
    return row;
  }));
  byId('confirm-import').disabled = !count || (issues.length > 0 && !byId('ack-invalid').checked);
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  if (!file) return;
  const version = ++sheetVersion;
  mapping.hidden = true;
  workbook = undefined;
  showImportError('파일을 읽고 있습니다.');
  try {
    const source = await readWorkbook(file);
    if (version !== sheetVersion) return;
    workbook = source;
    options(sourceSheet, workbook.sheets.map(({ name }, index) => [String(index), name]));
    sourceSheet.value = '0';
    await showSheet();
  } catch (error) {
    if (version === sheetVersion) showImportError(error.message);
  }
});
sourceSheet.addEventListener('change', showSheet);
headerRow.addEventListener('change', startMapping);
for (const name of columns) mapping.elements[name].addEventListener('change', () => updatePreview(true));
for (const id of ['ack-invalid', 'include-overlap']) byId(id).addEventListener('change', () => updatePreview());
mapping.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (mutating || byId('confirm-import').disabled) return;
  try {
    const { fresh, overlap } = splitOverlap(ledger.records, preview.records);
    const incoming = byId('include-overlap').checked ? [...fresh, ...overlap] : fresh;
    const expected = snapshot;
    const records = incoming.map((entry) => ({ ...entry, id: crypto.randomUUID(), source: fileInput.files[0].name, sheet: workbook.sheets[Number(sourceSheet.value)].name }));
    await save({ ...ledger, records: [...ledger.records, ...records] }, { expected });
    importDialog.close();
    byId('ledger-period').value = '';
    byId('ledger-status').value = '';
    byId('ledger-search').value = '';
    flow = 'withdrawal';
    ledgerPage = 0;
    render();
    notify(records.length + '건을 가져왔습니다. 업체 마스터에서 발행 여부를 지정하세요.');
  } catch (error) {
    showImportError(error.message);
    updatePreview();
  }
});

function download(name, contents, type) {
  const link = node('a');
  const url = URL.createObjectURL(new Blob([contents], { type }));
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

byId('open-import').addEventListener('click', () => {
  fileInput.value = '';
  mapping.hidden = true;
  showImportError();
  sheetVersion += 1;
  importDialog.showModal();
});
importDialog.addEventListener('close', () => { sheetVersion += 1; });
byId('show-demo').addEventListener('click', () => { demo = true; render(); });
byId('download-csv').addEventListener('click', () => download(
  'bluegreeny-' + (demo ? 'example-' : '') + 'transactions.csv',
  createCsv(visibleRecords, activeLedger().vendors), 'text/csv;charset=utf-8',
));
byId('data-link').addEventListener('click', () => dataDialog.showModal());
byId('backup').addEventListener('click', () => download('bluegreeny-backup-' + currentMonth + '.json',
  JSON.stringify(ledger, null, 2), 'application/json'));
const backupFile = byId('backup-file');
byId('restore').addEventListener('click', () => backupFile.click());
backupFile.addEventListener('change', async () => {
  const file = backupFile.files[0];
  backupFile.value = '';
  if (!file) return;
  const expected = snapshot;
  try {
    const next = readLedger(await file.text());
    if (!confirm('현재 장부를 백업의 거래 내역 ' + next.records.length + '건과 업체 분류로 교체할까요?')) return;
    await save(next, { expected, restore: true });
    dataDialog.close();
    render();
    notify('백업을 가져왔습니다.');
  } catch (error) {
    dataDialog.close();
    notify(error instanceof SyntaxError ? 'JSON 백업 파일을 읽을 수 없습니다.' : error.message);
  }
});
byId('reset-data').addEventListener('click', async () => {
  if (!confirm('저장한 모든 거래 내역과 업체 분류를 삭제할까요? JSON 백업에서 복원할 수 있습니다.')) return;
  try {
    await save(blankLedger(), { restore: true });
    dataDialog.close();
    render();
    notify('장부를 비웠습니다.');
  } catch (error) {
    dataDialog.close();
    notify(error.message);
  }
});
byId('print-report').addEventListener('click', () => window.print());
byId('print-all').addEventListener('change', (event) => {
  if (event.target.checked) {
    for (const { key, records } of reportVendors) if (records.length) printVendorKeys.add(key);
  } else {
    printVendorKeys.clear();
  }
  updatePrintSelection();
});
document.querySelectorAll('[data-close]').forEach((button) => {
  button.addEventListener('click', () => byId(button.dataset.close).close());
});
function resetLedgerPage() {
  ledgerPage = 0;
  renderLedger();
}
for (const button of flowButtons) button.addEventListener('click', () => { flow = button.dataset.flow; resetLedgerPage(); });
for (const id of ['ledger-period', 'ledger-status']) byId(id).addEventListener('change', resetLedgerPage);
byId('ledger-search').addEventListener('input', resetLedgerPage);
byId('previous-page').addEventListener('click', () => { ledgerPage -= 1; renderLedger(); });
byId('next-page').addEventListener('click', () => { ledgerPage += 1; renderLedger(); });
byId('vendor-search').addEventListener('input', () => renderVendors());
byId('vendor-status').addEventListener('change', () => renderVendors());
for (const button of vendorSortButtons) {
  button.addEventListener('click', () => {
    const key = button.dataset.vendorSort;
    vendorSortDirection = key === vendorSortKey ? -vendorSortDirection : key === 'count' || key === 'total' ? -1 : 1;
    vendorSortKey = key;
    renderVendors();
  });
}
for (const id of ['report-from', 'report-to']) byId(id).addEventListener('change', renderReport);
window.addEventListener('hashchange', () => {
  if (!layout.hidden) navigate(true);
});
window.addEventListener('storage', (event) => {
  if (layout.hidden || (event.key !== null && event.key !== storageKey)) return;
  load();
  render();
  if (importDialog.open && !mapping.hidden) updatePreview(true);
});
byId('lock-ledger').addEventListener('click', () => {
  layout.hidden = true;
  location.reload();
});
window.addEventListener('pagehide', () => { layout.hidden = true; });
setupPinLock('bluegreeny-pin:' + scope, () => {
  load();
  render();
  layout.hidden = false;
  navigate(true);
});
