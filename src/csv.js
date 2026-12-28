/** CSV text to an array of objects keyed by the header row. Handles quotes, CRLF and a BOM. */
export function parseCsv(text) {
  const rows = [];
  let head = null;
  let row = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  const endRow = () => {
    if (row.length > 1 || row[0]) {
      if (!head) head = row.map((h) => h.trim());
      else {
        const o = {};
        for (let c = 0; c < head.length; c++) o[head[c]] = row[c] ?? '';
        rows.push(o);
      }
    }
    row = [];
  };
  while (i < n) {
    let value;
    if (text[i] === '"') {
      value = '';
      i++;
      for (;;) {
        let q = text.indexOf('"', i);
        if (q < 0) q = n;
        value += text.slice(i, q);
        i = q + 1;
        if (text[i] !== '"') break;
        value += '"';
        i++;
      }
      while (i < n && text[i] !== ',' && text[i] !== '\n') i++;
    } else {
      let j = i;
      while (j < n && text[j] !== ',' && text[j] !== '\n') j++;
      value = text.slice(i, j).trim();
      i = j;
    }
    row.push(value);
    if (i >= n || text[i] === '\n') endRow();
    else if (i === n - 1) {
      row.push('');
      endRow();
    }
    i++;
  }
  return rows;
}
