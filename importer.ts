export type Sheet = { name: string; rows: string[][] };


const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
export function toNum(s: string): number | null {
    let t = String(s ?? '').trim();
    if (!t) return null;
    t = t.replace(/[٠-٩]/g, d => String(AR_DIGITS.indexOf(d))).replace(/٫/g, '.').replace(/[٬،,\s]/g, '').replace(/[^\d.\-]/g, '');
    if (t === '' || t === '-' || t === '.') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
}

export const MAX_BYTES = 12 * 1024 * 1024;
export const MAX_ROWS = 20000;

/* CSV / TSV / pasted text (blank lines are kept so row numbers match the file) */
export function parseDelimited(text: string): string[][] {
    text = text.replace(/^\uFEFF/, '');
    const first = text.split(/\r?\n/).slice(0, 8).join('\n');
    const counts: [string, number][] = [[',', (first.match(/,/g) || []).length], [';', (first.match(/;/g) || []).length], ['\t', (first.match(/\t/g) || []).length]];
    counts.sort((a, b) => b[1] - a[1]);
    const d = counts[0][1] > 0 ? counts[0][0] : ',';
    const rows: string[][] = [];
    let row: string[] = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (q) {
            if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
        } else if (ch === '"' && cell === '') q = true;
        else if (ch === d) { row.push(cell); cell = ''; }
        else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
        else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    while (rows.length && rows[rows.length - 1].every(c => c.trim() === '')) rows.pop();
    return rows.slice(0, MAX_ROWS);
}

/* Pure JS inflate (fallback when DecompressionStream is missing, e.g. older phones) */
const LB = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DB = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
type Huff = { count: Uint16Array; symbol: Uint16Array };
function buildHuff(lengths: number[], n: number): Huff {
    const count = new Uint16Array(16), offs = new Uint16Array(16), symbol = new Uint16Array(n);
    for (let i = 0; i < n; i++) count[lengths[i]]++;
    for (let l = 1; l < 15; l++) offs[l + 1] = offs[l] + count[l];
    for (let i = 0; i < n; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
    return { count, symbol };
}
export function inflateJs(src: Uint8Array, sizeHint = 0): Uint8Array {
    let pos = 0, bitbuf = 0, bitcnt = 0;
    let out = new Uint8Array(Math.max(1024, sizeHint));
    let op = 0;
    const bits = (need: number) => {
        let val = bitbuf;
        while (bitcnt < need) { if (pos >= src.length) throw new Error('inflate: unexpected end'); val |= src[pos++] << bitcnt; bitcnt += 8; }
        bitbuf = val >>> need; bitcnt -= need;
        return val & ((1 << need) - 1);
    };
    const put = (b: number) => { if (op >= out.length) { const n = new Uint8Array(out.length * 2); n.set(out); out = n; } out[op++] = b; };
    const decode = (h: Huff) => {
        let code = 0, first = 0, index = 0;
        for (let len = 1; len <= 15; len++) {
            code |= bits(1);
            const c = h.count[len];
            if (code - c < first) return h.symbol[index + (code - first)];
            index += c; first += c; first <<= 1; code <<= 1;
        }
        throw new Error('inflate: bad code');
    };
    let fixedL: Huff | null = null, fixedD: Huff | null = null;
    let last = 0;
    do {
        last = bits(1);
        const type = bits(2);
        if (type === 0) {
            bitbuf = 0; bitcnt = 0;
            const len = src[pos] | (src[pos + 1] << 8); pos += 4;
            for (let i = 0; i < len; i++) put(src[pos++]);
        } else if (type === 1 || type === 2) {
            let lh: Huff, dh: Huff;
            if (type === 1) {
                if (!fixedL) {
                    const l = new Array(288).fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280, 288);
                    fixedL = buildHuff(l, 288); fixedD = buildHuff(new Array(30).fill(5), 30);
                }
                lh = fixedL; dh = fixedD as Huff;
            } else {
                const nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
                const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
                const lengths: number[] = new Array(320).fill(0);
                for (let i = 0; i < ncode; i++) lengths[order[i]] = bits(3);
                const lencode = buildHuff(lengths.slice(0, 19), 19);
                let idx = 0;
                const ls: number[] = new Array(nlen + ndist).fill(0);
                while (idx < nlen + ndist) {
                    let sym = decode(lencode);
                    if (sym < 16) ls[idx++] = sym;
                    else {
                        let len = 0, rep: number;
                        if (sym === 16) { len = ls[idx - 1]; rep = 3 + bits(2); }
                        else if (sym === 17) rep = 3 + bits(3);
                        else rep = 11 + bits(7);
                        while (rep--) ls[idx++] = len;
                    }
                }
                lh = buildHuff(ls.slice(0, nlen), nlen);
                dh = buildHuff(ls.slice(nlen), ndist);
            }
            for (;;) {
                let sym = decode(lh);
                if (sym < 256) put(sym);
                else if (sym === 256) break;
                else {
                    sym -= 257;
                    const len = LB[sym] + bits(LE[sym]);
                    const ds = decode(dh);
                    const dist = DB[ds] + bits(DE[ds]);
                    for (let i = 0; i < len; i++) put(out[op - dist]);
                }
            }
        } else throw new Error('inflate: bad block');
    } while (!last);
    return out.subarray(0, op);
}

async function inflateRaw(data: Uint8Array, usize: number): Promise<Uint8Array> {
    const DS = (globalThis as unknown as { DecompressionStream?: new (f: string) => unknown }).DecompressionStream;
    if (DS) {
        try {
            const ds = new DS('deflate-raw') as ReadableWritablePair<Uint8Array, Uint8Array>;
            const stream = new Blob([data as unknown as BlobPart]).stream().pipeThrough(ds);
            return new Uint8Array(await new Response(stream as unknown as ReadableStream).arrayBuffer());
        } catch { /* fall back below */ }
    }
    return inflateJs(data, usize);
}
async function unzip(buf: ArrayBuffer): Promise<Record<string, () => Promise<string>>> {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('الملف مش xlsx سليم (مفيش فهرس zip)');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const out: Record<string, () => Promise<string>> = {};
    for (let i = 0; i < count; i++) {
        if (dv.getUint32(p, true) !== 0x02014b50) break;
        const flags = dv.getUint16(p + 8, true);
        const method = dv.getUint16(p + 10, true);
        const csize = dv.getUint32(p + 20, true);
        const usize = dv.getUint32(p + 24, true);
        const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
        const lho = dv.getUint32(p + 42, true);
        const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
        out[name.replace(/\\/g, '/')] = async () => {
            if (flags & 1) throw new Error('الملف محمي بكلمة سر. شيل الحماية واحفظه تاني.');
            if (dv.getUint32(lho, true) !== 0x04034b50) throw new Error('الملف تالف (zip)');
            const ln = dv.getUint16(lho + 26, true), le = dv.getUint16(lho + 28, true);
            const start = lho + 30 + ln + le;
            const raw = u8.subarray(start, start + csize);
            const data = method === 0 ? raw : method === 8 ? await inflateRaw(raw, usize) : (() => { throw new Error('طريقة ضغط مش مدعومة'); })();
            return new TextDecoder('utf-8').decode(data);
        };
        p += 46 + nlen + elen + clen;
    }
    return out;
}
function colIndex(ref: string): number {
    const m = /^\$?([A-Za-z]+)/.exec(ref);
    if (!m) return 0;
    let n = 0;
    for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
}
const local = (el: Element) => el.localName || el.nodeName.replace(/^.*:/, '');
const kids = (el: Element, name: string) => Array.from(el.children).filter(k => local(k) === name);
const textOf = (el: Element): string => {
    // concatenates <t> runs but not phonetic <rPh> text
    let s = '';
    for (const k of Array.from(el.children)) {
        const n = local(k);
        if (n === 't') s += k.textContent || '';
        else if (n === 'r') s += textOf(k);
    }
    return s;
};
export async function parseXlsx(buf: ArrayBuffer): Promise<Sheet[]> {
    const z = await unzip(buf);
    if (!z['xl/workbook.xml']) {
        if (z['content.xml'] || z['mimetype']) throw new Error('ده ملف ODS (LibreOffice). احفظه كـ xlsx أو csv وجرب تاني.');
        if (z['xl/workbook.bin']) throw new Error('ده ملف xlsb. احفظه كـ xlsx أو csv وجرب تاني.');
        throw new Error('الملف مش Excel (xlsx) سليم.');
    }
    const xml = async (name: string) => {
        if (!z[name]) return null;
        const d = new DOMParser().parseFromString(await z[name](), 'application/xml');
        if (d.getElementsByTagName('parsererror').length) throw new Error(`تعذّر قراءة جزء من الملف (${name})`);
        return d;
    };
    const wb = (await xml('xl/workbook.xml'))!;
    const rels = await xml('xl/_rels/workbook.xml.rels');
    const relMap: Record<string, string> = {};
    if (rels) Array.from(rels.getElementsByTagName('*')).filter(e => local(e) === 'Relationship').forEach(r => { relMap[r.getAttribute('Id') || ''] = r.getAttribute('Target') || ''; });
    const ss: string[] = [];
    const sst = await xml('xl/sharedStrings.xml');
    if (sst) Array.from(sst.getElementsByTagName('*')).filter(e => local(e) === 'si' && local(e.parentElement as Element) === 'sst').forEach(si => ss.push(textOf(si)));
    const sheets: Sheet[] = [];
    const sheetEls = Array.from(wb.getElementsByTagName('*')).filter(e => local(e) === 'sheet');
    for (let k = 0; k < sheetEls.length; k++) {
        const el = sheetEls[k];
        const rid = el.getAttribute('r:id') || Array.from(el.attributes).find(a => a.localName === 'id')?.value || '';
        let target = relMap[rid] || `worksheets/sheet${k + 1}.xml`;
        target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
        const doc = await xml(target);
        if (!doc) continue;
        const sd = Array.from(doc.getElementsByTagName('*')).find(e => local(e) === 'sheetData');
        if (!sd) continue;
        const rows: string[][] = [];
        let seq = 0;
        for (const r of kids(sd, 'row')) {
            seq++;
            const rn = Number(r.getAttribute('r')) || seq;
            seq = rn;
            if (rn > MAX_ROWS) break;
            const arr: string[] = [];
            let ci = 0;
            for (const c of kids(r, 'c')) {
                const ref = c.getAttribute('r');
                const idx = ref ? colIndex(ref) : ci;
                ci = idx + 1;
                const t = c.getAttribute('t');
                const vEl = kids(c, 'v')[0];
                let v = '';
                if (t === 's') v = ss[Number(vEl?.textContent)] ?? '';
                else if (t === 'inlineStr') { const is = kids(c, 'is')[0]; v = is ? textOf(is) : ''; }
                else if (t === 'e') v = '';
                else if (t === 'b') v = vEl?.textContent === '1' ? 'TRUE' : 'FALSE';
                else v = vEl?.textContent ?? '';
                arr[idx] = v;
            }
            while (rows.length < rn - 1) rows.push([]);
            rows[rn - 1] = Array.from(arr, x => x ?? '');
        }
        while (rows.length && rows[rows.length - 1].every(x => String(x ?? '').trim() === '')) rows.pop();
        sheets.push({ name: el.getAttribute('name') || `Sheet${k + 1}`, rows });
    }
    return sheets;
}

function readBuffer(file: File): Promise<ArrayBuffer> {
    if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
    return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result as ArrayBuffer); fr.onerror = () => rej(new Error('تعذّر فتح الملف من الجهاز')); fr.readAsArrayBuffer(file); });
}
export async function parseFile(file: File): Promise<Sheet[]> {
    if (file.size === 0) throw new Error('الملف فاضي (0 بايت). لو الملف على السحابة (Drive أو OneDrive) نزّله على الجهاز الأول.');
    if (file.size > MAX_BYTES) throw new Error(`الملف كبير (${Math.round(file.size / 1048576)} ميجا). الحد ${MAX_BYTES / 1048576} ميجا. احفظ الشيت اللي فيه المقايسة بس.`);
    const buf = await readBuffer(file);
    const u8 = new Uint8Array(buf);
    if (u8[0] === 0x50 && u8[1] === 0x4b) return await parseXlsx(buf);
    if (u8[0] === 0xd0 && u8[1] === 0xcf) throw new Error('ده ملف Excel قديم (xls) أو ملف محمي. افتحه في Excel واحفظه باسم xlsx أو csv وجرب تاني.');
    if (u8[0] === 0x25 && u8[1] === 0x50) throw new Error('ده ملف PDF مش جدول. محتاج xlsx أو csv.');
    let text: string;
    if (u8[0] === 0xff && u8[1] === 0xfe) text = new TextDecoder('utf-16le').decode(buf);
    else if (u8[0] === 0xfe && u8[1] === 0xff) text = new TextDecoder('utf-16be').decode(buf);
    else { try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1256').decode(buf); } }
    if (/^\s*<(!doctype|html)/i.test(text)) throw new Error('الملف ده صفحة HTML مش جدول. افتحه في Excel واحفظه xlsx أو csv.');
    return [{ name: file.name, rows: parseDelimited(text) }];
}

/* Mapping */
export type Field = 'code' | 'desc' | 'unit' | 'qty' | 'done' | 'price';
export const FIELDS: { key: Field; label: string }[] = [
    { key: 'code', label: 'رقم البند' }, { key: 'desc', label: 'وصف البند' }, { key: 'unit', label: 'الوحدة' }, { key: 'qty', label: 'الكمية' }, { key: 'done', label: 'الكمية المنفذة (اختياري)' }, { key: 'price', label: 'سعر الوحدة' },
];
const RX: Record<Field, RegExp> = {
    unit: /وحد|unit|uom/i,
    done: /منفذ|نفذ|executed|actual|done/i,
    qty: /كمي|qty|quantity|quantit/i,
    price: /سعر|فئة|فئه|price|rate/i,
    desc: /وصف|بيان|أعمال|اعمال|desc|item name|work/i,
    code: /رقم|كود|code|no\.?$|^م$|بند|item|ser/i,
};
export function guessMapping(header: string[]): Record<Field, number> {
    const map: Record<Field, number> = { code: -1, desc: -1, unit: -1, qty: -1, done: -1, price: -1 };
    const used = new Set<number>();
    (['unit', 'done', 'qty', 'price', 'desc', 'code'] as Field[]).forEach(f => {
        const i = header.findIndex((h, idx) => !used.has(idx) && RX[f].test(String(h ?? '')));
        if (i >= 0) { map[f] = i; used.add(i); }
    });
    return map;
}
export function headerScore(row: string[]): number {
    return (['unit', 'qty', 'price', 'desc'] as Field[]).filter(f => row.some(h => RX[f].test(String(h ?? '')))).length;
}
export function detectHeaderRow(rows: string[][]): number {
    for (let i = 0; i < Math.min(rows.length, 20); i++) if (headerScore(rows[i]) >= 2) return i + 1;
    return 0;
}

export type Parsed = { row: number; code: string; hasCode: boolean; desc: string; unit: string; qty: number; done: number | null; price: number };
export type RowError = { row: number; reason: string };
export function buildItems(rows: string[][], headerRow: number, map: Record<Field, number>): { items: Parsed[]; errors: RowError[] } {
    const items: Parsed[] = [];
    const errors: RowError[] = [];
    const seen = new Set<string>();
    rows.slice(headerRow).forEach((r, k) => {
        const row = headerRow + k + 1;
        const get = (f: Field) => (map[f] >= 0 ? String(r[map[f]] ?? '').trim() : '');
        const desc = get('desc');
        const qtyText = get('qty');
        const qty = toNum(qtyText);
        const code = get('code');
        if (r.every(x => String(x ?? '').trim() === '')) return;
        if (!desc && !qtyText) { errors.push({ row, reason: 'صف بدون وصف أو كمية (عنوان أو ملاحظة)' }); return; }
        if (!desc) { errors.push({ row, reason: 'مفيش وصف للبند' }); return; }
        if (qty === null) { errors.push({ row, reason: qtyText ? `الكمية مش رقم: ${qtyText.slice(0, 20)}` : 'مفيش كمية (غالبًا عنوان قسم)' }); return; }
        if (qty < 0) { errors.push({ row, reason: 'الكمية سالبة' }); return; }
        const doneText = get('done');
        const done = doneText ? toNum(doneText) : null;
        if (doneText && done === null) { errors.push({ row, reason: `الكمية المنفذة مش رقم: ${doneText.slice(0, 20)}` }); return; }
        if (done !== null && done < 0) { errors.push({ row, reason: 'الكمية المنفذة سالبة' }); return; }
        const priceText = get('price');
        const price = toNum(priceText);
        if (priceText && price === null) { errors.push({ row, reason: `السعر مش رقم: ${priceText.slice(0, 20)}` }); return; }
        if (price !== null && price < 0) { errors.push({ row, reason: 'السعر سالب' }); return; }
        if (code) {
            if (seen.has(code)) { errors.push({ row, reason: `كود البند مكرر: ${code}` }); return; }
            seen.add(code);
        }
        items.push({ row, code, hasCode: !!code, desc, unit: get('unit') || 'وحدة', qty, done, price: price ?? 0 });
    });
    return { items, errors };
}

export type Existing = { id: number; code: string; desc: string; unit: string; qty: number; price: number; done: number; billed: number; bv: number; cat: number };
export type Plan = {
    result: Existing[];
    added: number; updated: number; unchanged: number;
    notInFile: Existing[];       // existing items whose code is not in the file
    lost: Existing[];            // replace mode: existing items removed that had progress or billing
    removedClean: number;        // replace mode: removed items with no progress
    changes: { code: string; desc: string; from: string; to: string }[];
    repriced: string[];          // billed items whose rate changed
    overExecuted: Existing[];    // executed qty now above the new contract qty
    before: { contract: number; billed: number; unbilled: number };
    after: { contract: number; billed: number; unbilled: number };
};
const money = (xs: Existing[]) => ({
    contract: xs.reduce((a, i) => a + i.qty * i.price, 0),
    billed: xs.reduce((a, i) => a + i.bv, 0),
    unbilled: xs.reduce((a, i) => a + Math.max(0, i.done - i.billed) * i.price, 0),
});
export function makePlan(existing: Existing[], parsed: Parsed[], mode: 'merge' | 'replace', cat = 0, baseId = 0): Plan {
    const byCode = new Map<string, Existing>();
    existing.forEach(e => { if (!byCode.has(e.code)) byCode.set(e.code, e); });
    let nextId = Math.max(baseId, 0, ...existing.map(i => i.id));
    const matched = new Set<number>();
    const fileItems: Existing[] = [];
    const changes: Plan['changes'] = [];
    let added = 0, updated = 0, unchanged = 0;
    let autoCode = 0;
    const repriced: string[] = [];
    for (const p of parsed) {
        const e = p.hasCode ? byCode.get(p.code) : undefined;
        if (e) {
            matched.add(e.id);
            const n = { ...e, desc: p.desc, unit: p.unit, qty: p.qty, price: p.price, done: p.done ?? e.done };
            if (e.bv > 0 && e.price !== p.price) repriced.push(e.code);
            const same = e.desc === p.desc && e.unit === p.unit && e.qty === p.qty && e.price === p.price && e.done === (p.done ?? e.done);
            if (same) unchanged++; else {
                updated++;
                const f: string[] = [], t: string[] = [];
                if (e.qty !== p.qty) { f.push(`كمية ${e.qty}`); t.push(`${p.qty}`); }
                if (e.price !== p.price) { f.push(`سعر ${e.price}`); t.push(`${p.price}`); }
                if (p.done !== null && e.done !== p.done) { f.push(`منفذ ${e.done}`); t.push(`${p.done}`); }
                if (e.desc !== p.desc) { f.push('الوصف'); t.push('اتغير'); }
                if (e.unit !== p.unit) { f.push(`وحدة ${e.unit}`); t.push(p.unit); }
                changes.push({ code: e.code, desc: e.desc, from: f.join('، '), to: t.join('، ') });
            }
            fileItems.push(n);
        } else {
            added++;
            let code = p.code;
            if (!p.hasCode) { do { autoCode++; code = `جديد-${autoCode}`; } while (byCode.has(code)); }
            fileItems.push({ id: ++nextId, code, desc: p.desc, unit: p.unit, qty: p.qty, price: p.price, done: p.done ?? 0, billed: 0, bv: 0, cat });
        }
    }
    const notInFile = existing.filter(e => !matched.has(e.id));
    let result: Existing[];
    let lost: Existing[] = [];
    let removedClean = 0;
    if (mode === 'merge') {
        const updatedById = new Map(fileItems.filter(f => matched.has(f.id)).map(f => [f.id, f]));
        const newOnes = fileItems.filter(f => !matched.has(f.id));
        result = [...existing.map(e => updatedById.get(e.id) ?? e), ...newOnes];
    } else {
        result = fileItems;
        lost = notInFile.filter(e => e.done > 0 || e.billed > 0);
        removedClean = notInFile.length - lost.length;
    }
    return {
        result, added, updated, unchanged, notInFile, lost, removedClean, changes, repriced,
        overExecuted: result.filter(i => i.done > i.qty),
        before: money(existing), after: money(result),
    };
}

export function exportCsv(items: Existing[]): string {
    const q = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    return ['قسم,كود,وصف,وحدة,كمية,سعر,منفذ,مستخلص عنه', ...items.map(i => [i.cat === 1 ? 'تشطيبات' : 'هيكل', i.code, i.desc, i.unit, i.qty, i.price, i.done, i.billed].map(q).join(','))].join('\n');
}
