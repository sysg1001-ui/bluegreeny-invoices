export const statuses = { review: '발행 제외', eligible: '발행 대상', excluded: '발행 제외' };
const money = new Intl.NumberFormat('ko-KR');
export const won = (amount) => money.format(amount) + '원';
const clean = (value) => String(value ?? '').trim();
export const vendorKey = (value) => clean(value).normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase('ko-KR');
export const blankLedger = () => ({ version: 2, records: [], vendors: {} });

export function importDate(value, date1904) {
  const text = clean(value);
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  const parts = compact ?? /^(\d{4})\s*[.\/-]\s*(\d{1,2})\s*[.\/-]\s*(\d{1,2})(?:\.?\s*$|[T\s]+\d)/.exec(text);
  let date;
  if (parts) {
    date = parts.slice(1).map((part) => part.padStart(2, '0')).join('-');
  } else if (/^\d{1,7}(?:\.\d+)?$/.test(text)) {
    const serial = Math.floor(Number(text));
    if (!date1904 && serial === 60) throw new Error('거래일 형식을 확인해 주세요.');
    const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30);
    const time = new Date(base + serial * 86400000);
    if (Number.isFinite(time.valueOf())) date = time.toISOString().slice(0, 10);
  }
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || date < '1900-01-01' ||
    !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error('거래일 형식을 확인해 주세요.');
  }
  return date;
}

function amount(value) {
  const text = clean(value).replace(/^[₩￦]\s*/, '').replace(/\s*원$/, '');
  if (!text || /^[–—-]$/.test(text)) return 0;
  const match = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/.exec(text);
  if (!match) throw new Error('금액을 원 단위 숫자로 확인해 주세요.');
  const number = Number(match[1] + match[2].replaceAll(',', ''));
  if (!Number.isSafeInteger(number)) throw new Error('금액이 지원 범위를 초과합니다.');
  return number;
}

export function normalizeImport(rows, columns, date1904) {
  const records = [];
  const issues = [];
  const get = (cells, field) => cells[columns[field]];
  for (const { number, cells } of rows) {
    try {
      const net = amount(get(cells, 'net'));
      const deposit = columns.net === undefined ? amount(get(cells, 'deposit')) : Math.max(0, net);
      const withdrawal = columns.net === undefined ? amount(get(cells, 'withdrawal')) : Math.max(0, -net);
      if (!deposit && !withdrawal) continue;
      if (deposit && withdrawal) throw new Error('같은 행에 입금액과 출금액이 모두 있습니다.');
      const date = importDate(get(cells, 'date'), date1904);
      const vendor = clean(get(cells, 'vendor'));
      const memo = clean(get(cells, 'memo'));
      records.push({ date, vendor, memo, deposit, withdrawal, sourceRow: number });
    } catch (error) {
      issues.push({ number, message: error.message });
    }
  }
  return { records, issues };
}

export function splitOverlap(existing, incoming) {
  const overlap = [];
  const fresh = [];
  const counts = new Map();
  const key = ({ date, vendor, deposit, withdrawal, memo }) => JSON.stringify([date, vendorKey(vendor), deposit, withdrawal, memo]);
  for (const record of existing) {
    const fingerprint = key(record);
    counts.set(fingerprint, (counts.get(fingerprint) ?? 0) + 1);
  }
  for (const record of incoming) {
    const fingerprint = key(record);
    const count = counts.get(fingerprint) ?? 0;
    if (count > 0) {
      counts.set(fingerprint, count - 1);
      overlap.push(record);
    } else {
      fresh.push(record);
    }
  }
  return { fresh, overlap };
}

export function readLedger(text) {
  const ledger = JSON.parse(text);
  if (ledger?.version !== 2 || !Array.isArray(ledger.records) || !ledger.vendors ||
    typeof ledger.vendors !== 'object' || Array.isArray(ledger.vendors)) {
    throw new Error('블루그리니 JSON 백업 파일을 선택해 주세요.');
  }
  const ids = new Set();
  for (const record of ledger.records) {
    if (!record || !/^\d{4}-\d{2}-\d{2}$/.test(record.date) || record.date !== importDate(record.date) ||
      typeof record.id !== 'string' || !record.id || ids.has(record.id) ||
      typeof record.vendor !== 'string' || typeof record.memo !== 'string' ||
      !Number.isSafeInteger(record.deposit) || !Number.isSafeInteger(record.withdrawal) ||
      Boolean(record.deposit) === Boolean(record.withdrawal)) {
      throw new Error('백업의 거래 내역을 확인해 주세요.');
    }
    ids.add(record.id);
  }
  for (const [key, status] of Object.entries(ledger.vendors)) {
    if (!key || vendorKey(key) !== key || typeof status !== 'string' || !Object.hasOwn(statuses, status)) {
      throw new Error('백업의 업체 분류를 확인해 주세요.');
    }
  }
  return ledger;
}

export function vendorStatus(vendors, key) {
  return key && Object.hasOwn(vendors, key) && vendors[key] === 'eligible' ? 'eligible' : 'excluded';
}

export function listVendors(ledger) {
  const vendors = new Map();
  for (const record of ledger.records) {
    if (!record.withdrawal) continue;
    const key = vendorKey(record.vendor);
    if (!key) continue;
    if (!vendors.has(key)) {
      vendors.set(key, { key, name: record.vendor, status: vendorStatus(ledger.vendors, key), count: 0, total: 0n });
    }
    const vendor = vendors.get(key);
    vendor.total += BigInt(record.withdrawal);
    vendor.count += 1;
  }
  return [...vendors.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko-KR'));
}

export function withdrawalReport(ledger, { vendor, from, to, eligibleOnly }) {
  if (!vendor || (from && to && from > to) ||
    (eligibleOnly && vendorStatus(ledger.vendors, vendor) !== 'eligible')) return [];
  return ledger.records.filter(({ date, withdrawal, vendor: name }) => withdrawal !== 0 &&
    vendorKey(name) === vendor && (!from || date >= from) && (!to || date <= to))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function csvText(value) {
  const safe = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function createCsv(records, vendors) {
  const rows = [['거래일', '거래처', '적요', '입금액', '출금액', '발행 분류']];
  for (const { date, vendor, memo, deposit, withdrawal } of records) {
    rows.push([date, vendor, memo, deposit, withdrawal, withdrawal ? statuses[vendorStatus(vendors, vendorKey(vendor))] : '']);
  }
  return '\uFEFF' + rows.map((row) => row.map((value) => typeof value === 'number' ? value : csvText(value)).join(',')).join('\r\n');
}

export function sampleLedger(month) {
  const rows = [
    [18, '예시 그린 꽃집', '꽃 상품 대금', 0, 1320000],
    [16, '예시 포장상사', '포장재 구입', 0, 286000],
    [14, '예시 블룸 플라워', '꽃 주문 대금', 0, 880000],
    [11, '예시 그린 꽃집', '꽃 상품 대금', 0, 495000],
    [8, '예시 배송업체', '배송비', 0, 125000],
    [3, '예시 기타 입금', '보증금 반환', 110000, 0],
  ];
  return {
    version: 2,
    records: rows.map(([day, vendor, memo, deposit, withdrawal]) => ({
      id: 'example-' + day, date: month + '-' + String(day).padStart(2, '0'), vendor, memo, deposit, withdrawal,
    })),
    vendors: { [vendorKey('예시 그린 꽃집')]: 'eligible', [vendorKey('예시 배송업체')]: 'excluded' },
  };
}
