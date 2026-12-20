const maxBytes = 32 * 1024 * 1024;

export function parseCsv(text) {
  const rows = [];
  let cells = [];
  let value = '';
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let rowNumber = 1;
  const delimiter = text.slice(0, 2000).split(/\r?\n/).find((part) => part.trim())?.includes('\t') ? '\t' : ',';
  const finishRow = () => {
    cells.push(value);
    if (cells.some((cell) => cell.trim())) rows.push({ number: rowNumber, cells });
    cells = [];
    value = '';
    closedQuote = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        value += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        value += char;
        if (char === '\n') line += 1;
      }
    } else if (char === delimiter) {
      cells.push(value);
      value = '';
      closedQuote = false;
    } else if (char === '\n' || char === '\r') {
      finishRow();
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      line += 1;
      rowNumber = line;
    } else if (!value && !closedQuote && char === '"') {
      quoted = true;
    } else if (closedQuote || char === '"') {
      throw new Error('CSV ' + line + '행의 따옴표 형식이 올바르지 않습니다.');
    } else {
      value += char;
    }
  }
  if (quoted) throw new Error('CSV의 따옴표가 닫히지 않았습니다.');
  finishRow();
  return rows;
}

function sheetRows(sheet) {
  const rows = [];
  const dense = sheet['!data'] ?? [];
  dense.forEach((row, index) => {
    const cells = row.map((cell) => {
      if (!cell) return undefined;
      if (cell.t === 'e') return '#엑셀 오류';
      if (cell.f && cell.v === undefined) return '#계산값 없음';
      return cell.v;
    });
    if (cells.some((cell) => cell !== undefined && cell !== '')) rows.push({ number: index + 1, cells });
  });
  return rows;
}

export async function readWorkbook(file, excel = globalThis.XLSX) {
  if (file.size > maxBytes) throw new Error('32MB 이하의 파일을 선택해 주세요.');
  const buffer = await file.arrayBuffer();
  if (/\.csv$/i.test(file.name)) {
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      text = new TextDecoder('euc-kr').decode(buffer);
    }
    return { sheets: [{ name: 'CSV', read: () => parseCsv(text) }], date1904: false };
  }

  if (!/\.xlsx?$/i.test(file.name)) throw new Error('.xls, .xlsx 또는 .csv 파일을 선택해 주세요.');
  if (!excel) throw new Error('엑셀 읽기 기능을 불러오지 못했습니다. 페이지를 새로고침해 주세요.');
  let workbook;
  try {
    workbook = excel.read(new Uint8Array(buffer), { type: 'array', dense: true, cellText: false, cellDates: false });
  } catch {
    throw new Error('엑셀 파일을 읽을 수 없습니다. 파일 형식과 암호 설정을 확인해 주세요.');
  }
  const sheets = workbook.SheetNames
    .filter((name) => workbook.Sheets[name]?.['!data'])
    .map((name) => ({ name, read: () => sheetRows(workbook.Sheets[name]) }));
  if (!sheets.length) throw new Error('엑셀에서 읽을 수 있는 시트가 없습니다.');
  return { sheets, date1904: Boolean(workbook.Workbook?.WBProps?.date1904) };
}
