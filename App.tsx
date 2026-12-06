import React, { useEffect, useRef, useState } from 'react';
import { buildItems, detectHeaderRow, exportCsv, FIELDS, guessMapping, makePlan, parseDelimited, parseFile, type Field, type Sheet } from './importer';
import { Callout, Caption, Closing, CopyButton, Facts, FileButton, FileCard, Group, Header, Heading, NavLink, Paragraph, Route, Routes, useLocalState } from '@instinct/files';

type Item = { id: number; code: string; desc: string; unit: string; qty: number; price: number; done: number; billed: number; bv: number; cat: number };
type Doc = { id: number; title: string; kind: string; date: string; note: string };
type Settings = { project: string; client: string; advance: number; retention: number; vat: number };
type Extraction = { no: number; date: string; gross: number; advance: number; retention: number; vat: number; net: number; lines: number };

const SAMPLE_RAW: Omit<Item, 'bv' | 'cat'>[] = [
    { id: 1, code: '1-01', desc: 'حفر عام للأساسات', unit: 'م٣', qty: 850, price: 95, done: 850, billed: 850 },
    { id: 2, code: '1-02', desc: 'خرسانة عادية تحت القواعد', unit: 'م٣', qty: 110, price: 1850, done: 110, billed: 110 },
    { id: 3, code: '2-01', desc: 'خرسانة مسلحة للقواعد', unit: 'م٣', qty: 240, price: 4300, done: 180, billed: 120 },
    { id: 4, code: '2-02', desc: 'خرسانة مسلحة للأعمدة', unit: 'م٣', qty: 160, price: 4900, done: 70, billed: 40 },
    { id: 5, code: '2-03', desc: 'خرسانة مسلحة للأسقف', unit: 'م٣', qty: 420, price: 4600, done: 90, billed: 0 },
    { id: 6, code: '3-01', desc: 'مباني طوب أحمر ١٢ سم', unit: 'م٢', qty: 1900, price: 310, done: 0, billed: 0 },
    { id: 7, code: '4-01', desc: 'محارة داخلية', unit: 'م٢', qty: 3600, price: 185, done: 0, billed: 0 },
];
const SAMPLE_ITEMS: Item[] = SAMPLE_RAW.map(i => ({ ...i, bv: i.billed * i.price, cat: 0 }));
const SAMPLE_SETTINGS: Settings = { project: 'مشروع تجريبي: مبنى إداري', client: 'اسم المالك', advance: 10, retention: 5, vat: 14 };

const CATS = ['هيكل', 'تشطيبات'];
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const fmtQ = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-US');
const pct = (done: number, qty: number) => (qty > 0 ? (done / qty) * 100 : 0);

function NumInput({ value, onChange, label, disabled }: { value: number; onChange: (n: number) => void; label: string; disabled?: boolean }) {
    const [text, setText] = useState(String(value));
    useEffect(() => { if (Number(text) !== value) setText(String(value)); }, [value]);
    return <input className="pm-input" dir="ltr" inputMode="decimal" aria-label={label} disabled={disabled} value={text}
        onChange={e => { const t = e.target.value; setText(t); const n = Number(t); if (t.trim() !== '' && Number.isFinite(n) && n >= 0) onChange(n); else if (t.trim() === '') onChange(0); }} />;
}
function TxtInput({ value, onChange, label, disabled, wide }: { value: string; onChange: (s: string) => void; label: string; disabled?: boolean; wide?: boolean }) {
    return <input className={'pm-input' + (wide ? ' pm-wide' : '')} aria-label={label} disabled={disabled} value={value} onChange={e => onChange(e.target.value)} />;
}
function Bar({ p }: { p: number }) {
    const c = Math.max(0, Math.min(100, p));
    return <div className="pm-bar" role="img" aria-label={`${fmtQ(p)}٪`}><div className="pm-bar-fill" style={{ width: c + '%' }} /></div>;
}
function Confirm({ label, confirmLabel, onConfirm, danger, start }: { label: string; confirmLabel: string; onConfirm: () => void; danger?: boolean; start?: 'primary' | 'secondary' }) {
    const [ask, setAsk] = useState(false);
    if (!ask) return <FileButton variant={start ?? 'ghost'} compact onClick={() => setAsk(true)}>{label}</FileButton>;
    return <span className="pm-confirm">
        <FileButton variant={danger ? 'secondary' : 'primary'} compact onClick={() => { setAsk(false); onConfirm(); }}>{confirmLabel}</FileButton>
        <FileButton variant="ghost" compact onClick={() => setAsk(false)}>إلغاء</FileButton>
    </span>;
}

type Ctx = {
    items: Item[]; setItems: (f: (p: Item[]) => Item[]) => void;
    settings: Settings; setSettings: (s: Settings) => void;
    history: Extraction[]; setHistory: (h: Extraction[]) => void;
    docs: Doc[]; setDocs: (d: Doc[]) => void;
    fits: (items: Item[]) => Promise<boolean>;
    ready: boolean;
};

function totals(items: Item[], s: Settings) {
    const contract = items.reduce((a, i) => a + i.qty * i.price, 0);
    const executed = items.reduce((a, i) => a + i.done * i.price, 0);
    const billed = items.reduce((a, i) => a + i.bv, 0);
    const gross = items.reduce((a, i) => a + Math.max(0, i.done - i.billed) * i.price, 0);
    const advance = gross * s.advance / 100;
    const retention = gross * s.retention / 100;
    const vat = gross * s.vat / 100;
    return { contract, executed, billed, gross, advance, retention, vat, net: gross - advance - retention + vat };
}

function Summary({ c }: { c: Ctx }) {
    const t = totals(c.items, c.settings);
    const p = pct(t.executed, t.contract);
    const over = c.items.filter(i => i.done > i.qty);
    const notStarted = c.items.filter(i => i.done === 0).length;
    const finished = c.items.filter(i => i.qty > 0 && i.done >= i.qty).length;
    return <>
        <Group label="بيانات المشروع" heading>
            <div className="pm-form">
                <label>اسم المشروع<TxtInput wide label="اسم المشروع" value={c.settings.project} onChange={v => c.ready && c.setSettings({ ...c.settings, project: v })} /></label>
                <label>المالك<TxtInput wide label="المالك" value={c.settings.client} onChange={v => c.ready && c.setSettings({ ...c.settings, client: v })} /></label>
            </div>
        </Group>
        <Group label="نسبة الإنجاز" heading>
            <div className="pm-big">{fmtQ(p)}٪</div>
            <Bar p={p} />
            <Facts items={[
                { label: 'قيمة العقد (حسب الحصر)', value: `${fmt(t.contract)} ج.م` },
                { label: 'المنفذ حتى الآن', value: `${fmt(t.executed)} ج.م` },
                { label: 'المستخلص عنه سابقًا', value: `${fmt(t.billed)} ج.م` },
                { label: 'منفذ لم يُستخلص بعد', value: `${fmt(t.gross)} ج.م` },
                ...CATS.map((n, k) => { const xs = c.items.filter(i => i.cat === k); const v = xs.reduce((s, i) => s + i.qty * i.price, 0); const e = xs.reduce((s, i) => s + i.done * i.price, 0); return { label: `مقايسة ${n} (${xs.length} بند)`, value: `${fmt(v)} ج.م، منفذ ${fmtQ(pct(e, v))}٪` }; }),
                { label: 'عدد البنود', value: `${c.items.length} (منتهي ${finished}، لم يبدأ ${notStarted})` },
            ]} />
            {over.length > 0 && <Callout title="بنود منفذ فيها أكثر من الحصر" tone="warning">{over.map(i => i.code).join('، ')}. راجع الكميات في الموقف التنفيذي.</Callout>}
        </Group>
        <Group label="البيانات" heading>
            <Paragraph>لو بيانات المشروع ده تجريبية امسحها وابدأ بمقايساتك، أو ارجع للبيانات التجريبية. ده بيمس المشروع المفتوح بس.</Paragraph>
            <div className="pm-actions">
                <Confirm label="مسح بنود المشروع المفتوح" confirmLabel="تأكيد المسح" danger onConfirm={() => { if (!c.ready) return; c.setItems(() => []); c.setHistory([]); c.setSettings({ ...SAMPLE_SETTINGS, project: 'مشروع جديد', client: '' }); }} />
                <Confirm label="استرجاع البيانات التجريبية" confirmLabel="تأكيد الاسترجاع" danger onConfirm={() => { if (!c.ready) return; c.setItems(() => SAMPLE_ITEMS); c.setHistory([]); c.setSettings(SAMPLE_SETTINGS); }} />
            </div>
        </Group>
    </>;
}


function Importer({ c, cat }: { c: Ctx; cat: number }) {
    const [sheets, setSheets] = useState<Sheet[]>([]);
    const [sheetIdx, setSheetIdx] = useState(0);
    const [headerRow, setHeaderRow] = useState(0);
    const [map, setMap] = useState<Record<Field, number>>({ code: -1, desc: -1, unit: -1, qty: -1, done: -1, price: -1 });
    const [mode, setMode] = useState<'merge' | 'replace'>('merge');
    const [err, setErr] = useState('');
    const [note, setNote] = useState('');
    const [paste, setPaste] = useState('');
    const [fileName, setFileName] = useState('');
    const rows = sheets[sheetIdx]?.rows ?? [];
    const cols = Math.max(0, ...rows.slice(0, 40).map(r => r.length));
    const startMap = (rs: string[][]) => { const hr = detectHeaderRow(rs); setHeaderRow(hr); setMap(hr > 0 ? guessMapping(rs[hr - 1]) : { code: 0, desc: 1, unit: 2, qty: 3, done: -1, price: 4 }); };
    const load = (list: Sheet[], name: string) => {
        const usable = list.filter(x => x.rows.length > 0);
        if (usable.length === 0) { setErr('الملف فاضي أو مفيهوش بيانات.'); setSheets([]); return; }
        setErr(''); setNote(''); setSheets(usable); setFileName(name); setSheetIdx(0); startMap(usable[0].rows);
    };
    const pickSheet = (i: number) => { setSheetIdx(i); startMap(sheets[i].rows); };
    const [busy, setBusy] = useState('');
    const lastFile = useRef<File | null>(null);
    const readPasted = (t: string) => {
        if (!t.trim()) { setErr('المربع فاضي. الصق الجدول الأول.'); return; }
        setBusy(''); load([{ name: 'نص ملصوق', rows: parseDelimited(t) }], 'نص ملصوق');
    };
    const onFile = async (f: File | undefined) => {
        if (!f) { setBusy(''); setErr('مفيش ملف اتاختار. جرب تاني أو استخدم اللصق.'); return; }
        if (f === lastFile.current && busy) return;
        lastFile.current = f;
        setErr(''); setNote(''); setSheets([]);
        setBusy(`جارٍ قراءة ${f.name} (${Math.max(1, Math.round(f.size / 1024))} كيلو، ${f.type || 'نوع غير معروف'})`);
        try { load(await parseFile(f), f.name); }
        catch (e) {
            const m = e instanceof Error ? e.message : String(e);
            const arabic = /[\u0600-\u06FF]/.test(m);
            setSheets([]);
            setErr(arabic ? m : `تعذّر قراءة الملف. جرب تحفظه xlsx أو csv، أو الصق الجدول تحت. تفاصيل للدعم: ${f.name}، ${f.size} بايت، ${m.slice(0, 80)}`);
        }
        setBusy('');
    };
    const setHdr = (n: number) => { setHeaderRow(n); if (n > 0 && rows[n - 1]) setMap(guessMapping(rows[n - 1])); };

    const built = rows.length ? buildItems(rows, headerRow, map) : { items: [], errors: [] };
    const others = c.items.filter(i => i.cat !== cat);
    const scope = c.items.filter(i => i.cat === cat);
    const plan = makePlan(scope, built.items, mode, cat, Math.max(0, ...others.map(i => i.id)));
    const room = 5000;
    const tooMany = plan.result.length + others.length > room;
    const noCode = built.items.filter(i => !i.hasCode).length;
    const ok = c.ready && map.desc >= 0 && map.qty >= 0 && built.items.length > 0 && !tooMany;
    const dec = (b: number, a: number) => (a === b ? 'بدون تغيير' : `${fmt(b)} ← ${fmt(a)}`);
    const doImport = async () => {
        if (!ok) return;
        const next = [...others, ...plan.result];
        if (!(await c.fits(next))) { setErr('مساحة التخزين على الجهاز مش هتكفي الاستيراد ده. انسخ نسخة احتياطية (CSV) وامسح بنود من مشروع قديم، أو قلل البنود.'); return; }
        c.setItems(() => next);
        setNote(`تم: ${plan.added} بند جديد، ${plan.updated} بند اتحدّث، ${plan.unchanged} بدون تغيير${mode === 'replace' ? `، ${plan.lost.length + plan.removedClean} بند اتشال` : ''}.`);
        setSheets([]); setPaste('');
    };
    const sel = (f: Field, label: string) => <label key={f}>{label}
        <select className="pm-input" value={map[f]} aria-label={label} onChange={e => setMap({ ...map, [f]: Number(e.target.value) })}>
            <option value={-1}>بدون</option>
            {Array.from({ length: cols }, (_, i) => <option key={i} value={i}>{`عمود ${i + 1}${headerRow > 0 && rows[headerRow - 1]?.[i] ? ': ' + String(rows[headerRow - 1][i]).slice(0, 18) : ''}`}</option>)}
        </select></label>;
    const csv = exportCsv(c.items);
    const catName = CATS[cat];
    return <Group label={`استيراد مقايسة ${catName} من ملف`} heading>
        <Paragraph>ارفع ملف Excel (xlsx) أو CSV، أو الصق الجدول. هيتضاف في مقايسة ال{catName} بس، وبنود المقايسة التانية مش بتتأثر. لو الملف فيه عمود الكمية المنفذة هتتقرأ جنب الكمية. القراءة بتحصل على جهازك ومفيش حاجة بتتحفظ إلا بعد تأكيدك. البنود بتتطابق بكود البند وليس بترتيب الصف، والتنفيذ والمستخلصات بتفضل على نفس الكود.</Paragraph>
        <div className="pm-card">
            <strong>نسخة من الحصر الحالي</strong>
            <Caption>انسخها واحتفظ بها قبل الاستيراد (كود، وصف، وحدة، كمية، سعر، منفذ، مستخلص عنه).</Caption>
            <div className="pm-btns"><CopyButton text={csv} label="نسخ الحصر الحالي (CSV)" variant="secondary" compact /></div>
            <strong>الطريقة 1: لصق الجدول (الأضمن على الموبايل)</strong>
            <Caption>افتح ملف Excel، حدد الجدول كله (من صف العناوين لآخر بند)، انسخه، والصقه في المربع. هيتقرأ أول ما تلصق.</Caption>
            <textarea className="pm-input pm-area" aria-label="الصق الجدول" placeholder="الصق الجدول هنا" value={paste}
                onChange={e => setPaste(e.target.value)}
                onPaste={e => { const t = e.clipboardData?.getData('text'); if (t && t.trim()) { e.preventDefault(); setPaste(t); readPasted(t); } }} />
            <div className="pm-btns"><FileButton variant="secondary" compact onClick={() => readPasted(paste)}>قراءة النص الملصوق</FileButton></div>
            <strong>الطريقة 2: اختيار ملف xlsx أو csv</strong>
            <label className="pm-file">اضغط واختر الملف
                <input type="file" onClick={e => { (e.target as HTMLInputElement).value = ''; setErr(''); setBusy('في انتظار اختيار الملف...'); }}
                    onChange={e => { const f = e.target.files?.[0]; void onFile(f); }} onInput={e => { const f = (e.target as HTMLInputElement).files?.[0]; if (f && f !== lastFile.current) void onFile(f); }} />
            </label>
            <Caption>لو اخترت الملف ومفيش حاجة ظهرت بعد ثواني، المتصفح اللي فاتح الصفحة مش بيسمح بنقل الملفات. استخدم الطريقة 1 (اللصق).</Caption>
            {busy && <Caption>{busy}</Caption>}
            {err && <Callout title="مشكلة في الملف" tone="danger">{err}</Callout>}
            {note && <Callout title="تم الاستيراد" tone="note">{note}</Callout>}
        </div>
        {rows.length > 0 && <div className="pm-card">
            <strong>{fileName}: {rows.length} صف</strong>
            {sheets.length > 1 && <div className="pm-filters">{sheets.map((sh, i) => <FileButton key={i} compact pill variant={i === sheetIdx ? 'primary' : 'secondary'} onClick={() => pickSheet(i)}>{sh.name}</FileButton>)}</div>}
            <div className="pm-form">
                <label>رقم صف العناوين (0 = مفيش)<NumInput label="رقم صف العناوين" value={headerRow} onChange={n => setHdr(Math.min(Math.floor(n), rows.length))} /></label>
                {FIELDS.map(f => sel(f.key, f.label))}
            </div>
            {(map.desc < 0 || map.qty < 0) && <Callout title="ناقص" tone="warning">لازم تحدد عمود وصف البند وعمود الكمية.</Callout>}
            {map.code < 0 && <Callout title="مفيش عمود كود" tone="warning">من غير كود البند كل البنود هتتضاف كبنود جديدة ومش هتتطابق مع الموجود.</Callout>}
            <div className="pm-filters">
                <FileButton compact pill variant={mode === 'merge' ? 'primary' : 'secondary'} onClick={() => setMode('merge')}>تحديث بالكود</FileButton>
                <FileButton compact pill variant={mode === 'replace' ? 'primary' : 'secondary'} onClick={() => setMode('replace')}>استبدال مقايسة ال{catName} بالملف</FileButton>
            </div>
            <Caption>{mode === 'merge' ? 'تحديث بالكود: البند الموجود بنفس الكود يتحدّث وتفضل كمياته المنفذة والمستخلص عنها، والجديد يتضاف، والموجود وغير الموجود بالملف يفضل زي ما هو.' : 'الاستبدال: الحصر يبقى زي الملف بالظبط. البنود اللي كودها موجود بالملف تحتفظ بالتنفيذ والمستخلصات، والباقي يتشال.'}</Caption>
            <Heading sub="ده اللي هيحصل لو أكدت. لسه مفيش حاجة اتغيرت.">المعاينة</Heading>
            <Facts items={[
                { label: 'بنود جديدة', value: String(plan.added) },
                { label: 'بنود هتتحدّث', value: String(plan.updated) },
                { label: 'بدون تغيير', value: String(plan.unchanged) },
                { label: mode === 'merge' ? 'موجودة ومش في الملف (تفضل)' : 'هتتشال', value: String(mode === 'merge' ? plan.notInFile.length : plan.lost.length + plan.removedClean) },
                { label: 'صفوف متجاهَلة بأخطاء', value: String(built.errors.length) },
                { label: 'قيمة الحصر (ج.م)', value: dec(plan.before.contract, plan.after.contract) },
                { label: 'المستخلص عنه سابقًا (ج.م)', value: dec(plan.before.billed, plan.after.billed) },
                { label: 'منفذ غير مستخلص (ج.م)', value: dec(plan.before.unbilled, plan.after.unbilled) },
            ]} />
            {plan.repriced.length > 0 && <Callout title={`${plan.repriced.length} بند مستخلص عنه اتغير سعره`} tone="warning">{plan.repriced.slice(0, 6).join('، ')}{plan.repriced.length > 6 ? ' وغيرها' : ''}. المستخلصات السابقة بتفضل بقيمتها القديمة، والسعر الجديد بيسري على الكميات الجديدة بس.</Callout>}
            {plan.overExecuted.length > 0 && <Callout title="منفذ أكبر من الكمية الجديدة" tone="warning">{plan.overExecuted.slice(0, 6).map(i => i.code).join('، ')}{plan.overExecuted.length > 6 ? ' وغيرها' : ''}</Callout>}
            {noCode > 0 && <Callout title="صفوف بدون كود" tone="warning">{noCode} بند من غير كود هيتضاف كبند جديد ولا يتطابق مع الموجود.</Callout>}
            {plan.changes.length > 0 && <><Heading sub={`${plan.changes.length} بند`}>التعديلات</Heading>{plan.changes.slice(0, 5).map(ch => <div className="pm-line" key={ch.code}><div><bdi className="pm-code">{ch.code}</bdi> {ch.desc}</div><div className="pm-meta"><span>{ch.from} ← {ch.to}</span></div></div>)}{plan.changes.length > 5 && <Caption>وباقي التعديلات ({plan.changes.length - 5}).</Caption>}</>}
            {built.errors.length > 0 && <><Heading sub="مش هتتستورد">صفوف متجاهَلة</Heading>{built.errors.slice(0, 6).map(e => <div className="pm-line" key={e.row}><div className="pm-meta"><span>صف {e.row}</span><span>{e.reason}</span></div></div>)}{built.errors.length > 6 && <Caption>وباقي الصفوف ({built.errors.length - 6}).</Caption>}</>}
            {mode === 'replace' && plan.lost.length > 0 && <Callout title={`${plan.lost.length} بند عليهم تنفيذ أو مستخلصات هيتشالوا`} tone="danger">{plan.lost.slice(0, 6).map(i => `${i.code} (منفذ ${fmtQ(i.done)}، مستخلص ${fmtQ(i.billed)})`).join('، ')}{plan.lost.length > 6 ? ' وغيرها' : ''}. انسخ الحصر الحالي من فوق قبل التأكيد.</Callout>}
            {tooMany && <Callout title="عدد البنود كبير" tone="warning">الحد الأقصى {room} بند في المشروع الواحد.</Callout>}
            {ok ? <Confirm label={`استيراد (${built.items.length} بند من الملف)`}
                confirmLabel={mode === 'replace' && plan.lost.length > 0 ? `تأكيد: حذف ${plan.lost.length} بند عليهم تنفيذ` : mode === 'replace' ? 'تأكيد: استبدال الحصر' : 'تأكيد التحديث'}
                start="primary" danger={mode === 'replace' && plan.lost.length > 0} onConfirm={doImport} /> : <Caption>اختر الأعمدة المطلوبة لتفعيل الاستيراد.</Caption>}
        </div>}
    </Group>;
}

function CatTabs({ cat, setCat, items }: { cat: number; setCat: (n: number) => void; items: Item[] }) {
    return <div className="pm-filters">{CATS.map((n, k) => {
        const xs = items.filter(i => i.cat === k);
        return <FileButton key={k} compact pill variant={cat === k ? 'primary' : 'secondary'} onClick={() => setCat(k)}>{`مقايسة ${n} (${xs.length})`}</FileButton>;
    })}</div>;
}

function Boq({ c }: { c: Ctx }) {
    const [cat, setCat] = useState(0);
    const [d, setD] = useState({ code: '', desc: '', unit: 'م٢', qty: 0, price: 0 });
    const upd = (id: number, patch: Partial<Item>) => c.ready && c.setItems(p => p.map(i => (i.id === id ? { ...i, ...patch } : i)));
    const mine = c.items.filter(i => i.cat === cat);
    const add = () => {
        if (!c.ready || !d.desc.trim()) return;
        c.setItems(p => [...p, { id: Math.max(0, ...p.map(i => i.id)) + 1, code: d.code.trim() || String(p.filter(i => i.cat === cat).length + 1), desc: d.desc.trim(), unit: d.unit.trim() || 'وحدة', qty: d.qty, price: d.price, done: 0, billed: 0, bv: 0, cat }]);
        setD({ ...d, code: '', desc: '', qty: 0, price: 0 });
    };
    const total = mine.reduce((a, i) => a + i.qty * i.price, 0);
    const executed = mine.reduce((a, i) => a + i.done * i.price, 0);
    const other = 1 - cat;
    return <>
        <Group label="المقايسات" heading>
            <Paragraph>المقايسة مقسمة لمقايسة هيكل ومقايسة تشطيبات. اختار المقايسة، واستورد أو أضف بنودها، وكل بند ليه الكمية والكمية المنفذة جنب بعض.</Paragraph>
            <CatTabs cat={cat} setCat={setCat} items={c.items} />
            <Facts items={[
                { label: `قيمة مقايسة ${CATS[cat]}`, value: `${fmt(total)} ج.م` },
                { label: 'قيمة المنفذ', value: `${fmt(executed)} ج.م (${fmtQ(pct(executed, total))}٪)` },
                { label: `قيمة مقايسة ${CATS[other]}`, value: `${fmt(c.items.filter(i => i.cat === other).reduce((a, i) => a + i.qty * i.price, 0))} ج.م` },
            ]} />
        </Group>
        <Importer c={c} cat={cat} />
        <Group label={`إضافة بند في مقايسة ${CATS[cat]}`} heading>
            <div className="pm-form pm-card">
                <label>رقم البند<TxtInput label="رقم البند" value={d.code} onChange={v => setD({ ...d, code: v })} /></label>
                <label>وصف البند<TxtInput wide label="وصف البند" value={d.desc} onChange={v => setD({ ...d, desc: v })} /></label>
                <label>الوحدة<TxtInput label="الوحدة" value={d.unit} onChange={v => setD({ ...d, unit: v })} /></label>
                <label>الكمية<NumInput label="الكمية" value={d.qty} onChange={n => setD({ ...d, qty: n })} /></label>
                <label>سعر الوحدة (ج.م)<NumInput label="سعر الوحدة" value={d.price} onChange={n => setD({ ...d, price: n })} /></label>
                <FileButton variant="primary" onClick={add}>إضافة البند</FileButton>
            </div>
        </Group>
        <Group label={`بنود مقايسة ${CATS[cat]} (${mine.length} بند)`} heading>
            {mine.length === 0 && <Paragraph>لا توجد بنود في هذه المقايسة. استورد ملف أو أضف أول بند.</Paragraph>}
            {mine.map(i => <div className="pm-card" key={i.id}>
                <div className="pm-card-head"><bdi className="pm-code">{i.code}</bdi><TxtInput wide label="وصف البند" value={i.desc} onChange={v => upd(i.id, { desc: v })} /></div>
                <div className="pm-form">
                    <label>الوحدة<TxtInput label="الوحدة" value={i.unit} onChange={v => upd(i.id, { unit: v })} /></label>
                    <label>الكمية<NumInput label="الكمية" value={i.qty} onChange={n => upd(i.id, { qty: n })} /></label>
                    <label>الكمية المنفذة<NumInput label="الكمية المنفذة" value={i.done} onChange={n => upd(i.id, { done: n })} /></label>
                    <label>سعر الوحدة<NumInput label="سعر الوحدة" value={i.price} onChange={n => upd(i.id, { price: n })} /></label>
                    <div className="pm-sub">الإجمالي<strong>{fmt(i.qty * i.price)} ج.م</strong></div>
                    <div className="pm-sub">المنفذ<strong>{fmtQ(pct(i.done, i.qty))}٪</strong></div>
                    {i.bv > 0 && <Caption>سبق الاستخلاص عن {fmtQ(i.billed)} {i.unit} بقيمة {fmt(i.bv)} ج.م. تعديل السعر مش بيغيّر المستخلصات السابقة، والسعر الجديد بيسري على الكميات الجديدة بس.</Caption>}
                </div>
                <div className="pm-btns">
                    <FileButton compact variant="secondary" onClick={() => upd(i.id, { cat: other })}>{`نقل لمقايسة ${CATS[other]}`}</FileButton>
                    <Confirm label="حذف البند" confirmLabel="تأكيد الحذف" danger onConfirm={() => c.ready && c.setItems(p => p.filter(x => x.id !== i.id))} />
                </div>
            </div>)}
        </Group>
    </>;
}

const DOC_KINDS = ['مخططات', 'مقايسات', 'عقود', 'مراسلات', 'تقارير', 'أخرى'];
const MAX_DOCS = 200;
function Docs({ c }: { c: Ctx }) {
    const { docs, setDocs, ready } = c;
    const [kind, setKind] = useState('الكل');
    const [d, setD] = useState({ title: '', kind: DOC_KINDS[0], date: new Date().toISOString().slice(0, 10), note: '' });
    const add = () => {
        if (!ready || !d.title.trim() || docs.length >= MAX_DOCS) return;
        setDocs([...docs, { id: Math.max(0, ...docs.map(x => x.id)) + 1, title: d.title.trim().slice(0, 80), kind: d.kind, date: d.date.slice(0, 10), note: d.note.trim().slice(0, 160) }]);
        setD({ ...d, title: '', note: '' });
    };
    const shown = docs.filter(x => kind === 'الكل' || x.kind === kind);
    return <>
        <Group label="مستندات المشروع" heading>
            <Paragraph>سجل بمستندات المشروع: الاسم والنوع والتاريخ وملاحظة (مثلًا مكان الملف أو رقم الخطاب). الملفات نفسها مش بتتخزن هنا، السجل بس، وبيتحفظ على جهازك.</Paragraph>
            <div className="pm-form pm-card">
                <label>اسم المستند<TxtInput wide label="اسم المستند" value={d.title} onChange={v => setD({ ...d, title: v })} /></label>
                <label>النوع<select className="pm-input" aria-label="نوع المستند" value={d.kind} onChange={e => setD({ ...d, kind: e.target.value })}>{DOC_KINDS.map(k => <option key={k}>{k}</option>)}</select></label>
                <label>التاريخ<TxtInput label="التاريخ" value={d.date} onChange={v => setD({ ...d, date: v })} /></label>
                <label>ملاحظة<TxtInput wide label="ملاحظة" value={d.note} onChange={v => setD({ ...d, note: v })} /></label>
                <FileButton variant="primary" onClick={add}>إضافة المستند</FileButton>
                {docs.length >= MAX_DOCS && <Caption>وصلت للحد الأقصى ({MAX_DOCS} مستند).</Caption>}
            </div>
        </Group>
        <Group label={`السجل (${docs.length})`} heading>
            <div className="pm-filters">{['الكل', ...DOC_KINDS].map(k => <FileButton key={k} compact pill variant={kind === k ? 'primary' : 'secondary'} onClick={() => setKind(k)}>{k}</FileButton>)}</div>
            {shown.length === 0 && <Paragraph>لا توجد مستندات مسجلة.</Paragraph>}
            {shown.map(x => <div className="pm-card" key={x.id}>
                <div className="pm-card-head"><strong>{x.title}</strong></div>
                <div className="pm-meta"><span>{x.kind}</span><bdi>{x.date}</bdi></div>
                {x.note && <Caption>{x.note}</Caption>}
                <Confirm label="حذف" confirmLabel="تأكيد الحذف" danger onConfirm={() => ready && setDocs(docs.filter(y => y.id !== x.id))} />
            </div>)}
        </Group>
    </>;
}

function Status({ c }: { c: Ctx }) {
    const [filter, setFilter] = useState<'all' | 'open' | 'done' | 'todo'>('all');
    const [cat, setCat] = useState(0);
    const upd = (id: number, patch: Partial<Item>) => c.ready && c.setItems(p => p.map(i => (i.id === id ? { ...i, ...patch } : i)));
    const catItems = c.items.filter(i => i.cat === cat);
    const cv = catItems.reduce((a, i) => a + i.qty * i.price, 0), ev = catItems.reduce((a, i) => a + Math.min(i.done, i.qty) * i.price, 0);
    const list = catItems.filter(i => filter === 'all' ? true : filter === 'done' ? i.qty > 0 && i.done >= i.qty : filter === 'todo' ? i.done === 0 : i.done > 0 && i.done < i.qty);
    const names = { all: 'الكل', open: 'جاري', done: 'منتهي', todo: 'لم يبدأ' } as const;
    return <Group label="الموقف التنفيذي" heading>
        <Paragraph>اكتب الكمية المنفذة التراكمية لكل بند، والنسبة والمتبقي والقيمة بتتحسب لوحدها.</Paragraph>
        <CatTabs cat={cat} setCat={setCat} items={c.items} />
        <div className="pm-big">{fmtQ(pct(ev, cv))}٪</div><Bar p={pct(ev, cv)} /><Caption>{`إنجاز مقايسة ${CATS[cat]} بالقيمة: ${fmt(ev)} من ${fmt(cv)} ج.م`}</Caption>
        <div className="pm-filters">{(Object.keys(names) as (keyof typeof names)[]).map(k =>
            <FileButton key={k} compact pill variant={filter === k ? 'primary' : 'secondary'} onClick={() => setFilter(k)}>{names[k]}</FileButton>)}</div>
        {list.length === 0 && <Paragraph>لا توجد بنود في هذا التصنيف.</Paragraph>}
        {list.map(i => {
            const p = pct(i.done, i.qty);
            return <div className="pm-card" key={i.id}>
                <div className="pm-card-head"><bdi className="pm-code">{i.code}</bdi><strong>{i.desc}</strong></div>
                <Bar p={p} />
                <div className="pm-meta"><span>{fmtQ(p)}٪ منفذ</span><span>المتبقي {fmtQ(Math.max(0, i.qty - i.done))} {i.unit}</span></div>
                <div className="pm-form">
                    <label>المنفذ ({i.unit})<NumInput label="الكمية المنفذة" value={i.done} onChange={n => upd(i.id, { done: n })} /></label>
                    <div className="pm-sub">الكمية بالحصر<strong>{fmtQ(i.qty)} {i.unit}</strong></div>
                    <div className="pm-sub">قيمة المنفذ<strong>{fmt(i.done * i.price)} ج.م</strong></div>
                </div>
                <div className="pm-btns">
                    <FileButton compact variant="secondary" onClick={() => upd(i.id, { done: i.qty })}>تم تنفيذه بالكامل</FileButton>
                </div>
                {i.done > i.qty && <Caption>تنبيه: المنفذ أكبر من كمية الحصر.</Caption>}
                {i.done < i.billed && <Caption>تنبيه: المنفذ أقل من الكمية المستخلص عنها سابقًا.</Caption>}
            </div>;
        })}
    </Group>;
}

function Billing({ c }: { c: Ctx }) {
    const s = c.settings;
    const t = totals(c.items, s);
    const lines = c.items.filter(i => i.done > i.billed);
    const no = c.history.length + 1;
    const set = (k: keyof Settings, n: number) => c.ready && c.setSettings({ ...s, [k]: n });
    const approve = () => {
        if (!c.ready || lines.length === 0) return;
        c.setHistory([...c.history, { no, date: new Date().toISOString().slice(0, 10), gross: t.gross, advance: t.advance, retention: t.retention, vat: t.vat, net: t.net, lines: lines.length }]);
        c.setItems(p => p.map(i => (i.done > i.billed ? { ...i, billed: i.done, bv: i.bv + (i.done - i.billed) * i.price } : i)));
    };
    return <>
        <Group label="نسب المستخلص" heading>
            <div className="pm-form pm-card">
                <label>استرداد الدفعة المقدمة ٪<NumInput label="استرداد الدفعة المقدمة" value={s.advance} onChange={n => set('advance', n)} /></label>
                <label>ضمان أعمال ٪<NumInput label="ضمان أعمال" value={s.retention} onChange={n => set('retention', n)} /></label>
                <label>ضريبة القيمة المضافة ٪<NumInput label="ضريبة القيمة المضافة" value={s.vat} onChange={n => set('vat', n)} /></label>
            </div>
            <Caption>النسب أرقام مبدئية قابلة للتعديل حسب عقدك. راجعها قبل الاستخدام الفعلي.</Caption>
        </Group>
        <Group label={`المستخلص رقم ${no} (جاري)`} heading>
            {lines.length === 0 && <Paragraph>لا توجد كميات منفذة جديدة. حدّث الموقف التنفيذي أولًا.</Paragraph>}
            {lines.map(i => <div className="pm-line" key={i.id}>
                <div><bdi className="pm-code">{i.code}</bdi> {i.desc}</div>
                <div className="pm-meta"><span>{fmtQ(i.billed)} ← {fmtQ(i.done)} {i.unit}</span><span>هذه الفترة {fmtQ(i.done - i.billed)} × {fmt(i.price)}</span><strong>{fmt((i.done - i.billed) * i.price)} ج.م</strong></div>
            </div>)}
            <Facts items={[
                { label: 'إجمالي أعمال المستخلص', value: `${fmt(t.gross)} ج.م` },
                { label: `استرداد دفعة مقدمة ${s.advance}٪ (خصم)`, value: `− ${fmt(t.advance)} ج.م` },
                { label: `ضمان أعمال ${s.retention}٪ (خصم)`, value: `− ${fmt(t.retention)} ج.م` },
                { label: `ضريبة قيمة مضافة ${s.vat}٪ (إضافة)`, value: `+ ${fmt(t.vat)} ج.م` },
                { label: 'صافي المستحق', value: `${fmt(t.net)} ج.م` },
            ]} />
            {lines.length > 0 && <Confirm label={`اعتماد المستخلص رقم ${no}`} confirmLabel={`تأكيد: الكميات هتتقفل كمستخلص عنها`} onConfirm={approve} />}
        </Group>
        <Group label="المستخلصات السابقة" heading>
            {c.history.length === 0 && <Paragraph>لا توجد مستخلصات معتمدة بعد. البنود المعلَّمة كمستخلص عنها في البيانات التجريبية جاءت من مستخلصات سابقة غير مسجلة هنا.</Paragraph>}
            {c.history.map(h => <div className="pm-card" key={h.no}>
                <strong>مستخلص رقم {h.no}</strong> <Caption>{h.date}، {h.lines} بند</Caption>
                <Facts items={[{ label: 'إجمالي الأعمال', value: `${fmt(h.gross)} ج.م` }, { label: 'الصافي المستحق', value: `${fmt(h.net)} ج.م` }]} />
            </div>)}
        </Group>
    </>;
}

type Proj = { id: number; settings: Settings; items: Item[]; history: Extraction[]; docs: Doc[] };
type Db = { cur: number; projects: Proj[] };
type Tuple = [number, string, string, string, number, number, number, number, number?, number?];
const pack = (i: Item): Tuple => [i.id, i.code, i.desc, i.unit, i.qty, i.price, i.done, i.billed, i.bv, i.cat];
const unpack = (t: Tuple): Item => ({ id: t[0], code: t[1], desc: t[2], unit: t[3], qty: t[4], price: t[5], done: t[6], billed: t[7], bv: t[8] ?? t[7] * t[5], cat: t[9] ?? 0 });

const NCH = 4, CHUNK_CHARS = 14500, CAP_CHARS = NCH * CHUNK_CHARS;
const toB64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...Array.from(u.subarray(i, i + 8192))); return btoa(s); };
const fromB64 = (s: string) => { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
async function pipe(u: Uint8Array, kind: 'c' | 'd'): Promise<Uint8Array> {
    const g = globalThis as any;
    const st = kind === 'c' ? new g.CompressionStream('deflate-raw') : new g.DecompressionStream('deflate-raw');
    const w = st.writable.getWriter(); void w.write(u); void w.close();
    return new Uint8Array(await new Response(st.readable).arrayBuffer());
}
const toRaw = (d: Db) => ({ c: d.cur, p: d.projects.map(p => ({ i: p.id, s: p.settings, t: p.items.map(pack), h: p.history, d: p.docs })) });
const fromRaw = (r: any): Db => ({ cur: r.c, projects: r.p.map((p: any) => ({ id: p.i, settings: p.s, items: (p.t as Tuple[]).map(unpack), history: p.h ?? [], docs: p.d ?? [] })) });
async function encodeDb(d: Db): Promise<string> {
    const json = JSON.stringify(toRaw(d));
    if ((globalThis as any).CompressionStream) { try { return 'D' + toB64(await pipe(new TextEncoder().encode(json), 'c')); } catch { /* fall back to plain */ } }
    return 'J' + json;
}
async function decodeDb(s: string): Promise<Db | null> {
    try {
        const json = s[0] === 'D' ? new TextDecoder().decode(await pipe(fromB64(s.slice(1)), 'd')) : s.slice(1);
        const d = fromRaw(JSON.parse(json));
        return d.projects.length ? d : null;
    } catch { return null; }
}

function useDb() {
    const [k0, sk0, t0] = useLocalState<string>('pm.db.v3.0', '');
    const [k1, sk1, t1] = useLocalState<string>('pm.db.v3.1', '');
    const [k2, sk2, t2] = useLocalState<string>('pm.db.v3.2', '');
    const [k3, sk3, t3] = useLocalState<string>('pm.db.v3.3', '');
    const [l0, sl0, u0] = useLocalState<Tuple[]>('pm.items.v2.0', SAMPLE_ITEMS.map(pack));
    const [l1, sl1, u1] = useLocalState<Tuple[]>('pm.items.v2.1', []);
    const [l2, sl2, u2] = useLocalState<Tuple[]>('pm.items.v2.2', []);
    const [l3, sl3, u3] = useLocalState<Tuple[]>('pm.items.v2.3', []);
    const [ls, sls, u4] = useLocalState<Settings>('pm.settings.v1', SAMPLE_SETTINGS);
    const [lh, slh, u5] = useLocalState<Extraction[]>('pm.history.v1', []);
    const [ld, sld, u6] = useLocalState<Doc[]>('pm.docs.v1', []);
    const ready = [t0, t1, t2, t3, u0, u1, u2, u3, u4, u5, u6].every(x => x.ready);
    const [db, setDbState] = useState<Db | null>(null);
    const [msg, setMsg] = useState('');
    const [used, setUsed] = useState(0);
    const hydrated = useRef(false);
    const dbRef = useRef<Db | null>(null);
    const savedRef = useRef<Db | null>(null);
    const timer = useRef<any>(null);
    const fn = useRef<any>({});
    fn.current = { ch: [sk0, sk1, sk2, sk3], legacy: () => { sl0([]); sl1([]); sl2([]); sl3([]); sls(SAMPLE_SETTINGS); slh([]); sld([]); } };
    const writeChunks = (str: string) => { fn.current.ch.forEach((set: (v: string) => void, k: number) => set(str.slice(k * CHUNK_CHARS, (k + 1) * CHUNK_CHARS))); setUsed(str.length); };
    useEffect(() => {
        if (!ready || hydrated.current) return;
        hydrated.current = true;
        void (async () => {
            const str = [k0, k1, k2, k3].join('');
            let d = str ? await decodeDb(str) : null;
            if (d) setUsed(str.length);
            else {
                if (str) setMsg('تعذّر قراءة البيانات المحفوظة، اتفتح مشروع تجريبي.');
                d = { cur: 1, projects: [{ id: 1, settings: ls, items: [...l0, ...l1, ...l2, ...l3].map(unpack), history: lh, docs: ld }] };
                const enc = await encodeDb(d);
                if (enc.length <= CAP_CHARS) { writeChunks(enc); fn.current.legacy(); }
            }
            savedRef.current = d; dbRef.current = d; setDbState(d);
        })();
    }, [ready]);
    const setDb = (f: (d: Db) => Db) => {
        if (!dbRef.current) return;
        const n = f(dbRef.current);
        dbRef.current = n; setDbState(n);
        clearTimeout(timer.current);
        timer.current = setTimeout(async () => {
            const cur = dbRef.current; if (!cur) return;
            const s = await encodeDb(cur);
            if (s.length > CAP_CHARS) { setMsg('مساحة التخزين على الجهاز خلصت. آخر تعديل مااتحفظش.'); dbRef.current = savedRef.current; setDbState(savedRef.current); return; }
            writeChunks(s); savedRef.current = cur; setMsg('');
        }, 500);
    };
    const size = async (d: Db) => (await encodeDb(d)).length;
    return { db, setDb, ready: ready && db !== null, msg, used, size };
}
type Dbh = ReturnType<typeof useDb>;

function Projects({ c, h }: { c: Ctx; h: Dbh }) {
    const db = h.db;
    const [name, setName] = useState('');
    if (!db) return null;
    const addProject = () => {
        if (!name.trim() || !c.ready) return;
        h.setDb(d => { const id = Math.max(0, ...d.projects.map(p => p.id)) + 1; return { cur: id, projects: [...d.projects, { id, settings: { project: name.trim().slice(0, 60), client: '', advance: 10, retention: 5, vat: 14 }, items: [], history: [], docs: [] }] }; });
        setName('');
    };
    const pc = Math.round((h.used / CAP_CHARS) * 100);
    return <>
        <Group label="المشاريع" heading>
            <Paragraph>كل مشروع مستقل بمقايساته وموقفه التنفيذي ومستخلصاته ومستنداته. اختار المشروع من القائمة أو من هنا، وكل الصفحات بتشتغل على المشروع المفتوح.</Paragraph>
            <div className="pm-form pm-card">
                <label>اسم المشروع الجديد<TxtInput wide label="اسم المشروع الجديد" value={name} onChange={setName} /></label>
                <FileButton variant="primary" onClick={addProject}>إضافة مشروع</FileButton>
            </div>
            {db.projects.map(p => {
                const t = totals(p.items, p.settings);
                const open = p.id === db.cur;
                return <div className="pm-card" key={p.id}>
                    <div className="pm-card-head"><strong>{p.settings.project || 'مشروع بدون اسم'}</strong>{open && <Caption>المشروع المفتوح</Caption>}</div>
                    <Bar p={pct(t.executed, t.contract)} />
                    <Facts items={[
                        { label: 'قيمة المقايسات', value: `${fmt(t.contract)} ج.م` },
                        { label: 'نسبة الإنجاز', value: `${fmtQ(pct(t.executed, t.contract))}٪` },
                        { label: 'البنود / المستخلصات / المستندات', value: `${p.items.length} / ${p.history.length} / ${p.docs.length}` },
                    ]} />
                    <div className="pm-btns">
                        {!open && <FileButton compact variant="primary" onClick={() => c.ready && h.setDb(d => ({ ...d, cur: p.id }))}>فتح المشروع</FileButton>}
                        {db.projects.length > 1 && <Confirm label="حذف المشروع" confirmLabel={`تأكيد: حذف المشروع بكل بياناته`} danger onConfirm={() => c.ready && h.setDb(d => { const rest = d.projects.filter(x => x.id !== p.id); return { cur: rest.some(x => x.id === d.cur) ? d.cur : rest[0].id, projects: rest }; })} />}
                    </div>
                </div>;
            })}
        </Group>
        <Group label="مساحة التخزين" heading>
            <Bar p={pc} />
            <Facts items={[{ label: 'المستخدم من مساحة الجهاز', value: `${pc}٪` }, { label: 'عدد المشاريع', value: String(db.projects.length) }]} />
            <Caption>المساحة واحدة لكل المشاريع، والبيانات بتتضغط وبتتحفظ على جهازك ومتصفحك بس. لو قاربت على الامتلاء انسخ نسخة احتياطية (CSV) من صفحة المقايسات.</Caption>
            {h.msg && <Callout title="تنبيه التخزين" tone="danger">{h.msg}</Callout>}
        </Group>
    </>;
}

export function App() {
    const h = useDb();
    const db = h.db;
    const proj = db ? (db.projects.find(p => p.id === db.cur) ?? db.projects[0]) : null;
    const pid = proj?.id ?? 0;
    const upd = (f: (p: Proj) => Proj) => h.setDb(d => ({ ...d, projects: d.projects.map(p => (p.id === pid ? f(p) : p)) }));
    const ready = h.ready && !!proj;
    const c: Ctx = {
        items: proj?.items ?? [], setItems: f => upd(p => ({ ...p, items: f(p.items) })),
        settings: proj?.settings ?? SAMPLE_SETTINGS, setSettings: s => upd(p => ({ ...p, settings: s })),
        history: proj?.history ?? [], setHistory: x => upd(p => ({ ...p, history: x })),
        docs: proj?.docs ?? [], setDocs: x => upd(p => ({ ...p, docs: x })),
        fits: async items => !!db && (await h.size({ ...db, projects: db.projects.map(p => (p.id === pid ? { ...p, items } : p)) })) <= CAP_CHARS,
        ready,
    };
    return <FileCard lang="ar" dir="rtl">
        <Header title="نظام إدارة المشاريع" fact={c.settings.project} intro="مقايسات، موقف تنفيذي، ومستخلصات ومستندات لكل مشروع على حدة." />
        {db && db.projects.length > 1 && <label className="pm-switch">المشروع المفتوح
            <select className="pm-input" aria-label="المشروع المفتوح" value={pid} onChange={e => ready && h.setDb(d => ({ ...d, cur: Number(e.target.value) }))}>
                {db.projects.map(p => <option key={p.id} value={p.id}>{p.settings.project || 'مشروع بدون اسم'}</option>)}
            </select></label>}
        <nav className="file-nav" aria-label="صفحات النظام">
            <NavLink to="/projects">المشاريع</NavLink><NavLink to="/" end>الملخص</NavLink><NavLink to="/boq">المقايسات</NavLink><NavLink to="/status">الموقف التنفيذي</NavLink><NavLink to="/billing">المستخلصات</NavLink><NavLink to="/docs">مستندات المشروع</NavLink>
        </nav>
        <Routes>
            <Route path="/" element={<Summary c={c} />} />
            <Route path="/boq" element={<Boq c={c} />} />
            <Route path="/status" element={<Status c={c} />} />
            <Route path="/billing" element={<Billing c={c} />} />
            <Route path="/docs" element={<Docs c={c} />} />
            <Route path="/projects" element={<Projects c={c} h={h} />} />
        </Routes>
        <Closing>{h.msg || 'البيانات محفوظة على هذا الجهاز والمتصفح فقط.'}</Closing>
    </FileCard>;
}
