// THE BOOK web app: Excel export. Builds a themed .xlsx (My Bets + My Stats) in the browser, no libraries.
// buildBookXlsx({player, start, adj, bets:[{date,sport,game,bet,odds,stake,toWin,status}]}, logoPngBytes) -> Uint8Array

const C = { ink: 'FF1F1E1D', mute: 'FF6B665E', bg: 'FFFAF9F5', band: 'FFD97757', band2: 'FFC2603F', acc: 'FFC15F3C', chip: 'FFF6EFE9', white: 'FFFFFFFF', line: 'FFE8E4DA', pos: 'FF2F7A46', neg: 'FFB3261E', posBg: 'FFE2F5EA', negBg: 'FFFBE6DC' };
const FMT = { date: 164, odds: 165, money: 166, smoney: 167, pct: 168, spct: 169 };
const FMTS = { 164: 'mmm\\ d', 165: '\\+0;\\-0', 166: '#,##0.00', 167: '\\+#,##0.00;\\-#,##0.00', 168: '0.0%', 169: '\\+0.0%;\\-0.0%' };
const xe = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r2 = (n) => Math.round((+n || 0) * 100) / 100;
const col = (n) => { let s = ''; n++; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

/* ---------- styles: fonts / fills / borders / xfs built on demand ---------- */
function Styles() {
  const fonts = ['<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>'], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'], xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], memo = {};
  const add = (arr, x) => { let i = arr.indexOf(x); if (i < 0) { arr.push(x); i = arr.length - 1; } return i; };
  this.get = (o) => {
    const k = JSON.stringify(o); if (k in memo) return memo[k];
    const f = add(fonts, `<font>${o.b ? '<b/>' : ''}${o.i ? '<i/>' : ''}<sz val="${o.sz || 10}"/><color rgb="${o.c || C.ink}"/><name val="Inter"/><family val="2"/></font>`);
    const fl = o.fill ? add(fills, `<fill><patternFill patternType="solid"><fgColor rgb="${o.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const bd = o.bd === 'b' ? add(borders, `<border><left/><right/><top/><bottom style="thin"><color rgb="${C.line}"/></bottom><diagonal/></border>`)
      : o.bd === 't' ? add(borders, `<border><left/><right/><top style="medium"><color rgb="${C.band}"/></top><bottom/><diagonal/></border>`) : 0;
    const nf = o.nf || 0;
    const ind = o.ind ?? (o.h === 'left' || o.h === 'right' ? 1 : 0);
    const al = `<alignment${o.h ? ` horizontal="${o.h}"` : ''} vertical="${o.v || 'center'}"${ind ? ` indent="${ind}"` : ''}/>`;
    xfs.push(`<xf numFmtId="${nf}" fontId="${f}" fillId="${fl}" borderId="${bd}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"${nf ? ' applyNumberFormat="1"' : ''}>${al}</xf>`);
    return (memo[k] = xfs.length - 1);
  };
  this.xml = () => {
    const dx = (b, i, c, bg) => `<dxf><font>${b ? '<b/>' : ''}${i ? '<i/>' : ''}<color rgb="${c}"/></font>${bg ? `<fill><patternFill patternType="solid"><bgColor rgb="${bg}"/></patternFill></fill>` : ''}</dxf>`;
    const dxfs = [dx(1, 0, C.pos, C.posBg), dx(1, 0, C.neg, C.negBg), dx(1, 0, C.acc, C.negBg), dx(1, 0, C.pos), dx(1, 0, C.neg), dx(0, 1, C.mute), dx(0, 1, C.mute, C.chip)];
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<numFmts count="${Object.keys(FMTS).length}">${Object.entries(FMTS).map(([id, f]) => `<numFmt numFmtId="${id}" formatCode="${xe(f)}"/>`).join('')}</numFmts>`
      + `<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders>`
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>`
      + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="${dxfs.length}">${dxfs.join('')}</dxfs><tableStyles count="0"/></styleSheet>`;
  };
}
const DXF = { won: 0, lost: 1, open: 2, pos: 3, neg: 4, pending: 5, void: 6 };

/* ---------- sheet builder ---------- */
function Sheet(st, ncols, bgRows) {
  const rows = {}, heights = {}, cfs = [];
  this.bgRows = bgRows; this.ncols = ncols;
  const bgS = st.get({ fill: C.bg });
  this.set = (r, c, v, s, f) => { (rows[r] ??= {})[c] = { v, s, f }; };
  this.h = (r, ht) => { heights[r] = ht; };
  this.cf = (ref, dxf, formula) => cfs.push([ref, dxf, formula]);
  this.xml = (o) => {
    const last = Math.max(this.bgRows, ...Object.keys(rows).map(Number));
    let sd = '';
    for (let r = 1; r <= last; r++) {
      const cells = rows[r] || {};
      let rx = '';
      for (let c = 0; c < ncols; c++) {
        const ref = col(c) + r, x = cells[c];
        if (!x) { if (r <= this.bgRows) rx += `<c r="${ref}" s="${bgS}"/>`; continue; }
        const { v, s, f } = x;
        if (f != null) {
          const fx = `<f>${xe(f)}</f>`;
          if (typeof v === 'number' && isFinite(v)) rx += `<c r="${ref}" s="${s}">${fx}<v>${v}</v></c>`;
          else rx += `<c r="${ref}" s="${s}" t="str">${fx}<v>${xe(v ?? '')}</v></c>`;
        } else if (v == null || v === '') rx += `<c r="${ref}" s="${s}"/>`;
        else if (typeof v === 'number') rx += `<c r="${ref}" s="${s}"><v>${isFinite(v) ? v : 0}</v></c>`;
        else rx += `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xe(v)}</t></is></c>`;
      }
      const ht = heights[r];
      sd += `<row r="${r}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${rx}</row>`;
    }
    let pr = 1;
    const cf = cfs.map(([ref, d, fm]) => `<conditionalFormatting sqref="${ref}"><cfRule type="expression" dxfId="${d}" priority="${pr++}" stopIfTrue="1"><formula>${xe(fm)}</formula></cfRule></conditionalFormatting>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
      + `<sheetPr><tabColor rgb="${C.band}"/><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${col(ncols - 1)}${last}"/>`
      + `<sheetViews><sheetView showGridLines="0" workbookViewId="0"${o.selected ? ' tabSelected="1"' : ''}>${o.freeze ? `<pane ySplit="${o.freeze}" topLeftCell="A${o.freeze + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="B${o.freeze + 1}" sqref="B${o.freeze + 1}"/>` : '<selection activeCell="A1" sqref="A1"/>'}</sheetView></sheetViews>`
      + `<sheetFormatPr defaultRowHeight="15"/><cols>${o.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
      + `<sheetData>${sd}</sheetData>${o.filter ? `<autoFilter ref="${o.filter}"/>` : ''}${cf}`
      + `<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/><drawing r:id="rId1"/></worksheet>`;
  };
}

/* ---------- the workbook ---------- */
function excelDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return null;
  return Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 864e5);
}
function parseOdds(o) {
  const m = /^\s*([+\-\u2212]?\d+(?:\.\d+)?)/.exec(String(o ?? ''));
  if (!m) return null;
  const v = parseFloat(m[1].replace('−', '-'));
  return Math.abs(v) >= 100 ? v : null;
}
function payoutOf(st, stake, toWin) { return st === 'Won' ? r2(stake + toWin) : st === 'Push' || st === 'Cancelled' ? stake : st === 'Lost' ? 0 : 'pending'; }

export function buildBookXlsx(data, logo) {
  const st = new Styles();
  const player = String(data.player || 'Player'), now = data.now ? new Date(data.now) : new Date();
  const exported = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const bets = (data.bets || []).map((b) => {
    const stake = r2(b.stake), toWin = r2(b.toWin), status = String(b.status || 'Open');
    const odds = parseOdds(b.odds);
    return { date: excelDate(b.date), sport: String(b.sport || ''), game: String(b.game || ''), bet: String(b.bet || ''), odds: odds ?? (b.odds ? String(b.odds) : ''), stake, toWin, status };
  });
  const n = bets.length, R0 = 8, RL = n ? R0 + n - 1 : R0;

  /* ===== My Bets ===== */
  const W = [2, 10, 8, 26, 18, 8, 11, 11, 11, 12, 12, 2], NC = W.length;
  const s1 = new Sheet(st, NC, RL + 9);
  const bg = (o) => st.get({ fill: C.bg, ...o });
  [[1, 12], [2, 39.75], [3, 18], [4, 7.5], [5, 3.75], [6, 13.5], [7, 24]].forEach(([r, h]) => s1.h(r, h));
  s1.set(2, 10, 'Bet History', bg({ b: 1, sz: 13, h: 'right', v: 'bottom' }));
  s1.set(3, 10, `${player}  ·  Exported ${exported}  ·  Demo credits`, bg({ sz: 9, c: C.mute, h: 'right' }));
  for (let c = 0; c < NC; c++) s1.set(5, c, '', st.get({ fill: C.band }));
  const HD = [['Date', 'left'], ['Sport', 'center'], ['Game', 'left'], ['Bet', 'left'], ['Odds', 'right'], ['Stake', 'right'], ['To win', 'right'], ['Result', 'center'], ['Payout', 'right'], ['Net', 'right']];
  HD.forEach(([t, h], i) => s1.set(7, i + 1, t, st.get({ b: 1, c: C.white, fill: C.ink, h })));
  if (!n) {
    s1.h(R0, 21.75);
    for (let c = 1; c <= 10; c++) s1.set(R0, c, c === 1 ? 'No bets yet. Place a bet on the Games tab and export again.' : '', st.get({ fill: C.white, bd: 'b', i: 1, sz: 10, c: C.mute, h: 'left' }));
  }
  bets.forEach((b, i) => {
    const r = R0 + i, fill = i % 2 ? C.chip : C.white, base = { fill, bd: 'b' };
    s1.h(r, 21.75);
    const pay = payoutOf(b.status, b.stake, b.toWin), net = b.status === 'Open' || b.status === 'Disputed' || typeof pay !== 'number' ? 'pending' : r2(pay - b.stake);
    s1.set(r, 1, b.date ?? '', st.get({ ...base, nf: FMT.date, h: 'left' }));
    s1.set(r, 2, b.sport, st.get({ ...base, b: 1, sz: 9, c: C.acc, h: 'center' }));
    s1.set(r, 3, b.game, st.get({ ...base, h: 'left', ind: 0 }));
    s1.set(r, 4, b.bet, st.get({ ...base, h: 'left', ind: 0 }));
    s1.set(r, 5, b.odds, st.get({ ...base, nf: FMT.odds, h: 'right', ind: 0 }));
    s1.set(r, 6, b.stake, st.get({ ...base, nf: FMT.money, h: 'right', ind: 0 }));
    s1.set(r, 7, b.toWin, st.get({ ...base, nf: FMT.money, h: 'right', ind: 0 }));
    s1.set(r, 8, b.status, st.get({ ...base, b: 1, h: 'center' }));
    s1.set(r, 9, pay, st.get({ ...base, nf: FMT.money, h: 'right', ind: 0 }),
      `IF(I${r}="Won",ROUND(G${r}+H${r},2),IF(OR(I${r}="Push",I${r}="Cancelled"),G${r},IF(I${r}="Lost",0,"pending")))`);
    s1.set(r, 10, net, st.get({ ...base, b: 1, nf: FMT.smoney, h: 'right' }),
      `IF(OR(I${r}="Open",I${r}="Disputed",NOT(ISNUMBER(J${r}))),"pending",ROUND(J${r}-G${r},2))`);
  });
  const RT = RL + 1, sum = (k) => r2(bets.reduce((s, b) => s + (typeof b[k] === 'number' ? b[k] : 0), 0));
  const payTot = r2(bets.reduce((s, b) => { const p = payoutOf(b.status, b.stake, b.toWin); return s + (typeof p === 'number' ? p : 0); }, 0));
  const netTot = r2(bets.reduce((s, b) => { const p = payoutOf(b.status, b.stake, b.toWin); return s + (b.status !== 'Open' && b.status !== 'Disputed' && typeof p === 'number' ? p - b.stake : 0); }, 0));
  s1.h(RT, 21.75);
  const tS = (o) => st.get({ fill: C.bg, bd: 't', b: 1, ...o });
  for (let c = 1; c <= 10; c++) s1.set(RT, c, c === 1 ? 'Totals' : '', tS(c === 1 ? { h: 'left' } : {}));
  s1.set(RT, 6, sum('stake'), tS({ nf: FMT.money, h: 'right', ind: 0 }), `SUM(G${R0}:G${RL})`);
  s1.set(RT, 8, `${n} bet${n === 1 ? '' : 's'}`, tS({ h: 'center' }));
  s1.set(RT, 9, payTot, tS({ nf: FMT.money, h: 'right', ind: 0 }), `SUM(J${R0}:J${RL})`);
  s1.set(RT, 10, netTot, tS({ nf: FMT.smoney, h: 'right' }), `SUM(K${R0}:K${RL})`);
  s1.set(RT + 2, 1, 'Payout and Net are calculated from Stake and To win. Open bets show as pending. Change a Result to see what-if totals.', bg({ i: 1, sz: 9, c: C.mute, v: 'center' }));
  if (n) {
    const I = `I${R0}:I${RL}`, K = `K${R0}:K${RL}`;
    s1.cf(I, DXF.won, `I${R0}="Won"`); s1.cf(I, DXF.lost, `I${R0}="Lost"`); s1.cf(I, DXF.open, `I${R0}="Open"`); s1.cf(I, DXF.void, `OR(I${R0}="Cancelled",I${R0}="Push")`);
    s1.cf(K, DXF.pos, `AND(ISNUMBER(K${R0}),K${R0}>0)`); s1.cf(K, DXF.neg, `AND(ISNUMBER(K${R0}),K${R0}<0)`); s1.cf(K, DXF.pending, `NOT(ISNUMBER(K${R0}))`);
    s1.cf(`K${RT}`, DXF.pos, `K${RT}>0`); s1.cf(`K${RT}`, DXF.neg, `K${RT}<0`);
  }

  /* ===== My Stats ===== */
  const sports = [...new Set(bets.map((b) => b.sport).filter(Boolean))].sort();
  const s2 = new Sheet(st, 8, 30);
  [[1, 12], [2, 39.75], [3, 18], [4, 7.5], [5, 3.75], [6, 13.5], [7, 24]].forEach(([r, h]) => s2.h(r, h));
  s2.set(2, 6, 'My Stats', bg({ b: 1, sz: 13, h: 'right', v: 'bottom' }));
  s2.set(3, 6, `${player}  ·  Updates from the My Bets tab`, bg({ sz: 9, c: C.mute, h: 'right' }));
  for (let c = 0; c < 8; c++) s2.set(5, c, '', st.get({ fill: C.band }));
  s2.set(7, 1, 'Stat', st.get({ b: 1, c: C.white, fill: C.ink, h: 'left' }));
  s2.set(7, 2, 'Value', st.get({ b: 1, c: C.white, fill: C.ink, h: 'right' }));
  s2.set(7, 5, 'Sport', st.get({ b: 1, c: C.white, fill: C.ink, h: 'left' }));
  s2.set(7, 6, 'Net', st.get({ b: 1, c: C.white, fill: C.ink, h: 'right' }));
  const MB = (c) => `'My Bets'!$${c}$${R0}:$${c}$${RL}`, H = MB('I'), G = MB('G');
  const cnt = (s) => bets.filter((b) => b.status === s).length;
  const won = cnt('Won'), lost = cnt('Lost'), push = cnt('Push');
  const wag = r2(bets.filter((b) => !['Open', 'Disputed', 'Cancelled'].includes(b.status)).reduce((s, b) => s + b.stake, 0));
  const risk = r2(bets.filter((b) => b.status === 'Open' || b.status === 'Disputed').reduce((s, b) => s + b.stake, 0));
  const start = r2(data.start), adj = r2(data.adj);
  const bySport = sports.map((sp) => [sp, r2(bets.filter((b) => b.sport === sp).reduce((s, b) => { const p = payoutOf(b.status, b.stake, b.toWin); return s + (b.status !== 'Open' && b.status !== 'Disputed' && typeof p === 'number' ? p - b.stake : 0); }, 0))]);
  const best = bySport.length ? bySport.reduce((a, b) => (b[1] > a[1] ? b : a)) : null;
  const fmtS = (v) => (v > 0 ? '+' : v < 0 ? '-' : '') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const SR0 = 9, SRL = sports.length ? SR0 + sports.length - 1 : SR0;
  const STATS = [
    ['Starting balance', start, FMT.money, null],
    ['Deposits and withdrawals', adj, FMT.smoney, null],
    ['Record (W-L-P)', `${won}-${lost}-${push}`, 0, `COUNTIF(${H},"Won")&"-"&COUNTIF(${H},"Lost")&"-"&COUNTIF(${H},"Push")`],
    ['Win rate', won + lost ? won / (won + lost) : 0, FMT.pct, `IFERROR(COUNTIF(${H},"Won")/(COUNTIF(${H},"Won")+COUNTIF(${H},"Lost")),0)`],
    ['Total wagered (settled)', wag, FMT.money, `SUMIFS(${G},${H},"<>Open",${H},"<>Disputed",${H},"<>Cancelled")`],
    ['Net profit', netTot, FMT.smoney, `SUM(${MB('K')})`],
    ['ROI', wag ? netTot / wag : 0, FMT.spct, 'IFERROR(C13/C12,0)'],
    ['Open bets', cnt('Open'), 0, `COUNTIF(${H},"Open")`],
    ['At risk (open stakes)', risk, FMT.money, `SUMIFS(${G},${H},"Open")+SUMIFS(${G},${H},"Disputed")`],
    ['Available to bet', r2(start + adj + netTot - risk), FMT.money, 'C8+C9+C13-C16'],
    ['Best sport', best ? `${best[0]} (${fmtS(best[1])})` : '—', 0, sports.length ? `IFERROR(INDEX($F$${SR0}:$F$${SRL},MATCH(MAX($G$${SR0}:$G$${SRL}),$G$${SR0}:$G$${SRL},0))&" ("&TEXT(MAX($G$${SR0}:$G$${SRL}),"+#,##0.00;-#,##0.00;0.00")&")","—")` : null],
  ];
  STATS.forEach(([label, v, nf, f], i) => {
    const r = 8 + i, fill = i % 2 ? C.chip : C.white;
    s2.h(r, 21.75);
    s2.set(r, 1, label, st.get({ fill, bd: 'b', h: 'left' }));
    s2.set(r, 2, v, st.get({ fill, bd: 'b', b: 1, nf, h: 'right' }), f);
  });
  const RB = 8 + STATS.length;
  s2.h(RB, 27.75);
  s2.set(RB, 1, 'Current balance', st.get({ fill: C.band2, b: 1, sz: 12, c: C.white, h: 'left' }));
  s2.set(RB, 2, r2(start + adj + netTot), st.get({ fill: C.band2, b: 1, sz: 12, c: C.white, nf: FMT.money, h: 'right' }), 'C8+C9+C13');
  s2.set(RB + 2, 1, 'Current balance counts credits held on open bets. Demo credits only. No real money.', bg({ i: 1, sz: 9, c: C.mute }));
  s2.cf('C9', DXF.pos, 'C9>0'); s2.cf('C9', DXF.neg, 'C9<0');
  s2.cf('C13:C14', DXF.pos, 'C13>0'); s2.cf('C13:C14', DXF.neg, 'C13<0');
  s2.set(8, 5, 'Net by sport', bg({ i: 1, sz: 9, c: C.mute, h: 'left' }));
  s2.set(8, 6, '', bg({}));
  if (!sports.length) { s2.set(SR0, 5, '—', st.get({ fill: C.white, bd: 'b', c: C.mute, h: 'left' })); s2.set(SR0, 6, '', st.get({ fill: C.white, bd: 'b' })); }
  bySport.forEach(([sp, v], i) => {
    const r = SR0 + i, fill = i % 2 ? C.chip : C.white;
    s2.set(r, 5, sp, st.get({ fill, bd: 'b', b: 1, c: C.acc, h: 'left' }));
    s2.set(r, 6, v, st.get({ fill, bd: 'b', nf: FMT.smoney, h: 'right' }), `SUMIFS(${MB('K')},${MB('C')},F${r})`);
  });
  if (sports.length) { s2.cf(`G${SR0}:G${SRL}`, DXF.pos, `G${SR0}>0`); s2.cf(`G${SR0}:G${SRL}`, DXF.neg, `G${SR0}<0`); }
  s2.bgRows = Math.max(30, RB + 6, SRL + 4);

  /* ===== package ===== */
  const sheet1 = s1.xml({ widths: W, freeze: 7, filter: `B7:K${RL}`, selected: 1 });
  const sheet2 = s2.xml({ widths: [2, 28, 18, 4, 2, 14, 14, 2] });
  const drawing = (id) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="1638000" cy="456840"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="THE BOOK logo" descr="THE BOOK"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1638000" cy="456840"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`;
  const rel = (items) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, t, tg]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/${t}" Target="${tg}"/>`).join('')}</Relationships>`;
  const OD = 'officeDocument/2006/relationships/';
  const iso = now.toISOString().replace(/\.\d+Z$/, 'Z');
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/><Override PartName="/xl/drawings/drawing2.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`],
    ['_rels/.rels', rel([['rId1', OD + 'officeDocument', 'xl/workbook.xml'], ['rId2', 'package/2006/relationships/metadata/core-properties', 'docProps/core.xml'], ['rId3', OD + 'extended-properties', 'docProps/app.xml']])],
    ['docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>THE BOOK · ${xe(player)}</dc:title><dc:creator>THE BOOK</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`],
    ['docProps/app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>THE BOOK</Application></Properties>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="My Bets" sheetId="1" r:id="rId1"/><sheet name="My Stats" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'My Bets'!$B$7:$K$${RL}</definedName></definedNames><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', rel([['rId1', OD + 'worksheet', 'worksheets/sheet1.xml'], ['rId2', OD + 'worksheet', 'worksheets/sheet2.xml'], ['rId3', OD + 'styles', 'styles.xml']])],
    ['xl/worksheets/sheet1.xml', sheet1],
    ['xl/worksheets/sheet2.xml', sheet2],
    ['xl/worksheets/_rels/sheet1.xml.rels', rel([['rId1', OD + 'drawing', '../drawings/drawing1.xml']])],
    ['xl/worksheets/_rels/sheet2.xml.rels', rel([['rId1', OD + 'drawing', '../drawings/drawing2.xml']])],
    ['xl/drawings/drawing1.xml', drawing(2)],
    ['xl/drawings/drawing2.xml', drawing(3)],
    ['xl/drawings/_rels/drawing1.xml.rels', rel([['rId1', OD + 'image', '../media/logo.png']])],
    ['xl/drawings/_rels/drawing2.xml.rels', rel([['rId1', OD + 'image', '../media/logo.png']])],
    ['xl/media/logo.png', logo],
    ['xl/styles.xml', st.xml()],
  ];
  return zip(files);
}

/* ---------- minimal ZIP (stored, no compression) ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u) => { let c = 0xFFFFFFFF; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  const d = new Date(), dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
  for (const [name, content] of files) {
    const nm = enc.encode(name), data = typeof content === 'string' ? enc.encode(content) : content, crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dt, true); h.setUint16(12, dd, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), nm, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dt, true); c.setUint16(14, dd, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nm);
    off += 30 + nm.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)], out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}
