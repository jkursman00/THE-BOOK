// THE BOOK web app. Book Bucks only (play money): no real money is wagered, deposited or paid out.
import {
  initializeApp, getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendPasswordResetEmail, signOut,
  getFirestore, connectFirestoreEmulator, doc, collection, query, where, onSnapshot, getDoc, setDoc,
  updateDoc, writeBatch, runTransaction, increment, serverTimestamp,
} from './vendor/firebase.js';
import {
  LG, LEAGUES, BOOK, PROMOK, r2, toC, ratioOf, toAm, scoreboardUrl, summaryUrl, parseGame, buildPx, grade,
  fmtLine, pickLabelOf, settleDelta, finalText, PROP_STATS, propLabel,
} from './lib.js';
import { buildBookXlsx } from './export.js';
import { HELP } from './helper.js';

/* ---------- small helpers ---------- */
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f2 = (n) => Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n) => (n < 0 ? '−' : '') + f2(n) + ' BB';
const sgn = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + f2(n) + ' BB';
const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const pd = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const fmtD = (s) => (s ? pd(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
const ms = (t) => (t && typeof t.toMillis === 'function' ? t.toMillis() : +t || 0);
const isBook = (n) => String(n).trim().toLowerCase() === BOOK.toLowerCase();
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
const newId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
// Status line: short notices fade back to the normal line after a few seconds.
let baseStatus = '', statusT = 0;
// Team logo from ESPN's CDN (hidden if it fails to load).
const logo = (u) => (u && /^https:\/\/a\.espncdn\.com\//.test(u) ? `<img class="tl" src="${esc(u)}" alt="" loading="lazy" decoding="async" width="22" height="22" onerror="this.style.visibility='hidden'">` : '<span class="tl"></span>');
const gameLogos = (id) => { const g = id ? rawGame(id) : null; return g && (g.al || g.hl) ? `<span class="tls">${logo(g.al)}${logo(g.hl)}</span>` : ''; };
// Small confirmation popup at the bottom of the screen.
let toastT = 0;
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; el.classList.remove('out'); clearTimeout(toastT); toastT = setTimeout(() => { el.classList.add('out'); toastT = setTimeout(() => { el.hidden = true; }, 300); }, 3200); }
const status = (t, keep) => {
  $('#status').textContent = t; clearTimeout(statusT);
  if (keep) baseStatus = t; else statusT = setTimeout(() => { $('#status').textContent = baseStatus; }, 6000);
};
const errMsg = (x) => {
  const c = x?.code || '';
  if (c === 'permission-denied') return 'The price may have just moved, the game may have started, or it is over your limit. Check the slip and try again.';
  if (c.includes('wrong-password') || c.includes('invalid-credential')) return 'That email and password do not match.';
  if (c.includes('user-not-found')) return 'No account uses that email.';
  if (c.includes('email-already-in-use')) return 'An account already uses that email. Sign in instead.';
  if (c.includes('weak-password')) return 'Use a password with at least 6 characters.';
  if (c.includes('invalid-email')) return 'That email address does not look right.';
  if (c.includes('too-many-requests')) return 'Too many tries. Wait a minute and try again.';
  if (c.includes('network')) return 'Network problem. Check your connection.';
  return x?.message || 'Something went wrong.';
};
// Mobile tables: label each cell with its column header.
new MutationObserver(() => {
  for (const c of document.querySelectorAll('.stack td:not([data-l])')) {
    let i = 0, p = c;
    while ((p = p.previousElementSibling)) i += p.colSpan;
    c.dataset.l = c.closest('table').rows[0].cells[i]?.textContent || '';
  }
}).observe(document, { childList: true, subtree: true });

/* ---------- Firebase ---------- */
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
let fbConfig;
if (local) fbConfig = { apiKey: 'demo-key', authDomain: 'localhost', projectId: 'demo-thebook' };
else fbConfig = await (await fetch('/__/firebase/init.json')).json();
const app = initializeApp(fbConfig);
const auth = getAuth(app);
const db = getFirestore(app);
if (local) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

/* ---------- state ---------- */
let user = null, isAdm = false, ME = null, mode = 'god';
let pub = { playC: 0, boost: 0, paused: false, maxWinC: 0, ntfy: '' };
let house = { bankC: 10000000, members: [], dues: 0, duesStart: '' };
let bk = { exposureC: 0, netC: 0 };
let gdocs = {}, lines = {}, promos = {}, live = {}, dets = {};
let rawBets = [], bets = [], users = {}, funds = {}, hedges = {}, dues = {}, msgs = {};
let pendingName = '', lg = 'all', act = null, slip = null, wOff = 0, unsubs = [];
const settling = new Set();

const cfg = () => ({
  members: (house.members || []).map(String).filter((m) => !isBook(m)), dues: +house.dues || 0, duesStart: String(house.duesStart || ''),
  bank: (+house.bankC || 0) / 100, boost: +pub.boost || 0, maxBet: (+pub.maxWinC || 0) / 100, paused: !!pub.paused, play: (+pub.playC || 0) / 100,
});
const isPlayer = () => !isAdm || mode === 'play';

/* ---------- games (job snapshot + live ESPN overlay + line sheet) ---------- */
const games = () => {
  const out = [];
  for (const d of Object.values(gdocs)) {
    if (!d || !LG[d.lg]) continue;
    for (const g0 of d.games || []) {
      const g = { ...g0, ...(live[g0.id] || {}), lg: d.lg, key: d.lg + '-' + d.date };
      const ln = lines[g.id];
      // Betting closes at the scheduled start, even if ESPN still says pre-game (the database rules do the same).
      g.locked = g.state === 'pre' && Date.parse(g.start) <= Date.now();
      g.px = ln && ln.state === 'pre' && g.state === 'pre' && !g.locked ? ln.px || {} : {};
      g.promo = !!(ln && ln.promo && g.state === 'pre');
      out.push(g);
    }
  }
  return out;
};
const gameById = (id) => games().find((g) => g.id === id);
function rawGame(id) { for (const d of Object.values(gdocs)) if (d) for (const g of d.games || []) if (g.id === id) return { ...g, lg: d.lg }; return null; }

/* ---------- bets ---------- */
function mapBet(id, v) {
  return {
    ...v, id, uid: v.uid || '', a: String(v.a || ''), b: String(v.b || ''), status: String(v.status || 'Open'),
    stakeA: (+v.riskC || 0) / 100, stakeB: (+v.winC || 0) / 100, createdAt: ms(v.createdAt), settledAt: ms(v.settledAt), cancelAt: ms(v.cancelAt),
  };
}
function rebuild() {
  bets = rawBets.map(([id, v]) => mapBet(id, v)).sort((x, y) => x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1));
  const cnt = {};
  // Each friend's bets are numbered #1, #2… (the same number they see). Friend-vs-friend custom bets are #C1, #C2…
  bets.forEach((b, i) => {
    b.num = 1000 + i + 1;
    const k = b.uid || '~custom'; cnt[k] = (cnt[k] || 0) + 1;
    if (b.uid) b.seq = cnt[k];
    b.no = b.uid ? '#' + cnt[k] : '#C' + cnt[k];
    b.ref = b.uid ? b.a + ' ' + b.no : b.no;
  });
}
const myBets = () => bets.filter((b) => user && b.uid === user.uid);
const vb = () => (isPlayer() ? myBets() : bets);

function nets() {
  const n = {};
  for (const m of cfg().members) n[m] = 0;
  for (const b of bets) {
    n[b.a] ??= 0; n[b.b] ??= 0;
    if (b.status === 'Won') { n[b.a] += b.stakeB; n[b.b] -= b.stakeB; }
    else if (b.status === 'Lost') { n[b.a] -= b.stakeA; n[b.b] += b.stakeA; }
  }
  for (const k in n) n[k] = r2(n[k]);
  return n;
}
function settleUp(n) {
  const cr = [], dr = [];
  for (const [k, v] of Object.entries(n)) { if (v > 0.004) cr.push([k, v]); else if (v < -0.004) dr.push([k, -v]); }
  cr.sort((a, b) => b[1] - a[1]); dr.sort((a, b) => b[1] - a[1]);
  const out = []; let i = 0, j = 0;
  while (i < dr.length && j < cr.length) {
    const x = r2(Math.min(dr[i][1], cr[j][1]));
    if (x > 0) out.push([dr[i][0], cr[j][0], x]);
    dr[i][1] = r2(dr[i][1] - x); cr[j][1] = r2(cr[j][1] - x);
    if (dr[i][1] <= 0.004) i++;
    if (cr[j][1] <= 0.004) j++;
  }
  return out;
}
function bank() {
  const start = cfg().bank, net = (+bk.netC || 0) / 100, exp = (+bk.exposureC || 0) / 100;
  const roll = r2(start + net);
  return { start, net: r2(net), roll, exp: r2(exp), avail: r2(roll - exp) };
}
function acct(u) {
  if (!u) return { start: 0, adj: 0, net: 0, risk: 0, bal: 0, avail: 0 };
  const start = (+u.startC || 0) / 100, adj = (+u.adjC || 0) / 100, net = (+u.netC || 0) / 100, risk = (+u.heldC || 0) / 100;
  return { start, adj, net, risk, bal: r2(start + adj + net), avail: r2(start + adj + net - risk) };
}
function myBal() {
  const a = acct(ME); let w = 0, l = 0;
  for (const b of myBets()) { if (b.status === 'Won') w++; else if (b.status === 'Lost') l++; }
  return { ...a, w, l };
}
const weekStart = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
function duesOwed(name) {
  const c = cfg();
  if (isBook(name) || !c.dues || !c.duesStart) return 0;
  let w = weekStart(pd(c.duesStart)), n = 0; const end = weekStart(new Date());
  while (w <= end) { const k = iso(w) + '_' + slug(name); if (!dues[k]?.paid) n++; w.setDate(w.getDate() + 7); }
  return r2(n * c.dues);
}
const people = () => { const s = new Set(cfg().members); s.add(BOOK); for (const b of bets) { if (b.a) s.add(b.a); if (b.b) s.add(b.b); } return [...s]; };

/* ---------- money-moving writes ---------- */
// Settle, cancel or void a bet with the matching account and house changes, in one transaction.
async function closeBet(id, r, extra = {}) {
  await runTransaction(db, async (t) => {
    const ref = doc(db, 'bets/' + id);
    const s = await t.get(ref);
    const b = s.data();
    if (!b || !(b.status === 'Open' || b.status === 'Disputed')) throw new Error('This bet is already closed.');
    const d = settleDelta(b, r === 'Cancelled' ? 'Push' : r);
    const up = { status: r, ...extra };
    if (r === 'Cancelled') up.cancelAt = Date.now(); else up.settledAt = Date.now();
    t.update(ref, up);
    if (d.user) t.update(doc(db, 'users/' + b.uid), { heldC: increment(d.user.heldC), netC: increment(r === 'Cancelled' ? 0 : d.user.netC) });
    if (d.bk.exposureC || d.bk.netC) t.update(doc(db, 'config/bk'), { exposureC: increment(d.bk.exposureC), netC: increment(r === 'Cancelled' ? 0 : d.bk.netC) });
  });
}
async function autoSettle() {
  if (!isAdm) return;
  for (const b of bets) {
    if (b.status !== 'Open' || !b.gameId || settling.has(b.id)) continue;
    const g = gameById(b.gameId);
    if (!g || g.state !== 'post' || !g.done) continue;
    const r = grade(b, g);
    if (!r) continue;
    settling.add(b.id);
    try { await closeBet(b.id, r, { auto: true, result: finalText(g) }); } catch (_) { /* job may have settled it first */ }
  }
}
function ntfy(text, title = 'THE BOOK: new bet') {
  const topic = pub.ntfy;
  if (!topic) return;
  const u = `https://ntfy.sh/${encodeURIComponent(topic)}?title=${encodeURIComponent(title)}&tags=football&click=${encodeURIComponent(location.origin + '/#hedge')}`;
  return fetch(u, { method: 'POST', body: text, keepalive: true }).then((r) => r.ok).catch(() => false);
}

/* ---------- excel export (player's own bets and stats) ---------- */
let xlsLogo = null;
async function exportXlsx() {
  const msg = $('#xlsMsg');
  if (!ME) { msg.textContent = 'Join first, then export your bets.'; return; }
  try {
    if (!xlsLogo) { const r = await fetch('export-logo.png'); if (!r.ok) throw new Error('logo'); xlsLogo = new Uint8Array(await r.arrayBuffer()); }
    const m = myBal();
    const rows = myBets().sort((x, y) => (x.seq || 0) - (y.seq || 0)).map((b) => {
      const gl = String(b.gameLabel || ''), k = gl.indexOf(': ');
      return { date: b.date || (b.createdAt ? iso(new Date(b.createdAt)) : ''), sport: LG[b.lg] || (k > 0 ? gl.slice(0, k) : ''), game: k > 0 ? gl.slice(k + 2) : gl, bet: b.pickLabel || b.terms || '', odds: b.odds || '', stake: b.stakeA, toWin: b.stakeB, status: b.status };
    });
    const bytes = buildBookXlsx({ player: ME.name, start: m.start, adj: m.adj, bets: rows }, xlsLogo);
    const fn = 'THE BOOK - ' + (String(ME.name).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Player') + ' - ' + iso(new Date()) + '.xlsx';
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const a = document.createElement('a'); a.href = url; a.download = fn; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    msg.textContent = 'Downloaded ' + fn;
  } catch (x) { msg.textContent = 'Could not build the file. Please try again.'; }
}
$('#xlsBtn').addEventListener('click', exportXlsx);

/* ---------- player view ---------- */
function renderPlayer() {
  const m = myBal(), open = myBets().filter((b) => b.status === 'Open').length;
  $('#kpis').innerHTML = [[money(m.avail), 'left to bet'], [money(m.risk), 'at risk'], [sgn(m.net), 'won / lost so far']].map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  $('#mineK').innerHTML = [[money(m.avail), 'BB available'], [money(m.start), 'Started with'], [money(m.risk), 'On open bets'], [sgn(m.net), 'Net so far'], [open, 'Open bets'], [m.w + '-' + m.l, 'Wins-losses']].map(([v, l]) => `<div class="kg"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  const list = myBets().sort((x, y) => y.seq - x.seq);
  $('#mineR').innerHTML = list.length ? list.map((b) => {
    const g = gameById(b.gameId), started = b.start && Date.parse(b.start) <= Date.now();
    const lv = g && g.state === 'in' && b.status === 'Open' ? `<div class="livepill pos">${esc(g.away)} ${esc(g.as)}, ${esc(g.home)} ${esc(g.hs)} · ${esc(g.detail)}${((r) => (r === 'Won' ? ' · you are winning' : r === 'Lost' ? ' · you are losing' : ' · even'))(grade(b, g))}</div>` : '';
    const acts = b.status === 'Open' && !started ? `<button class="sm" type="button" data-pcancel="${esc(b.id)}">Cancel</button>` : '<span class="note">Locked</span>';
    return `<tr><td class="n">#${b.seq}</td><td>${gameLogos(b.gameId)}${esc(b.gameLabel || '')}</td><td><strong>${esc(b.pickLabel || b.terms)}</strong><div class="note">${esc(b.odds || '')}</div>${b.result ? `<div class="note">${esc(b.result)}</div>` : ''}${lv}</td><td class="n">${money(b.stakeA)} / ${money(b.stakeB)}</td><td><span class="st ${esc(b.status)}">${esc(b.status === 'Won' ? 'You won' : b.status === 'Lost' ? 'You lost' : b.status)}</span></td><td>${acts}</td></tr>`;
  }).join('') : '<tr><td colspan="6" class="muted">No bets yet. Pick a line on the Games tab.</td></tr>';
}
document.addEventListener('click', async (e) => {
  const c = e.target.closest('[data-pcancel]');
  if (!c) return;
  const b = bets.find((x) => x.id === c.dataset.pcancel);
  if (!b || b.status !== 'Open' || (b.start && Date.parse(b.start) <= Date.now())) return;
  if (isAdm) { status('Use the Bets tab in GOD MODE to cancel bets.'); return; }
  c.disabled = true;
  try {
    const w = writeBatch(db);
    w.update(doc(db, 'bets/' + b.id), { status: 'Cancelled', cancelAt: serverTimestamp() });
    w.update(doc(db, 'users/' + user.uid), { heldC: increment(-b.riskC), lastBet: b.id });
    w.update(doc(db, 'config/bk'), { exposureC: increment(-b.winC), lastBet: b.id });
    await w.commit();
    ntfy(`${ME?.name || 'A player'} cancelled: ${b.pickLabel} (${money(b.stakeA)})`, 'THE BOOK: bet cancelled');
    toast(`Bet cancelled. ${money(b.stakeA)} is back in your balance.`);
  } catch (x) { status('Could not cancel: ' + errMsg(x)); c.disabled = false; }
});

/* ---------- funds ---------- */
function renderFunds() {
  const pl = isPlayer(), c$ = (v) => `<td class="n ${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${sgn(r2(v))}</td>`;
  const tx = Object.entries(funds).map(([id, d]) => ({ id, ...d })).filter((d) => !pl || (user && d.uid === user.uid)).sort((a, b) => ms(b.at) - ms(a.at));
  $('#fundL').innerHTML = tx.length ? tx.map((d) => `<tr><td>${esc(new Date(ms(d.at)).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</td><td>${esc(d.name || '')}</td>${c$((+d.amtC || 0) / 100)}<td>${esc(d.note || '')}</td></tr>`).join('') : '<tr><td colspan="4" class="muted">No deposits or withdrawals yet.</td></tr>';
  $('#fundF').hidden = pl;
  if (pl) {
    const a = myBal();
    $('#fundK').innerHTML = [[money(a.bal), 'Funds in your account'], [money(a.avail), 'Available to bet'], [money(a.risk), 'On open bets'], [sgn(a.net), 'Won / lost on bets']].map(([v, l]) => `<div class="kg"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
    $('#fundHead').innerHTML = '<tr><th>Account</th><th class="n">Amount</th></tr>';
    $('#fundR').innerHTML = [['Starting funds', a.start, 0], ['Deposits and withdrawals', a.adj, 1], ['Won / lost on settled bets', a.net, 1], ['Funds in account', a.bal, 0], ['Held on open bets', -a.risk, 1], ['Available to bet', a.avail, 0]].map(([l, v, s]) => `<tr><td>${esc(l)}</td>${s ? c$(v) : `<td class="n"><strong>${money(v)}</strong></td>`}</tr>`).join('');
    $('#fundN').textContent = 'Book Bucks only. Nothing real is deposited or paid out.';
    return;
  }
  const bkk = bank(), rows = Object.entries(users).map(([uid, p]) => ({ uid, n: p.name || uid, c: p.email || '', a: acct(p) }));
  const held = rows.reduce((s, r) => s + r.a.bal, 0);
  $('#fundK').innerHTML = [[money(bkk.roll), 'The Book bankroll'], [money(Math.max(0, bkk.avail)), 'Book free to cover bets'], [money(held), 'Funds held by players'], [rows.length, 'Player accounts']].map(([v, l]) => `<div class="kg"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  $('#fundHead').innerHTML = '<tr><th>Account</th><th class="n">Starting</th><th class="n">Deposits</th><th class="n">Bets won/lost</th><th class="n">On open bets</th><th class="n">In account</th><th class="n">Available</th></tr>';
  $('#fundR').innerHTML = `<tr><td><strong>The Book</strong></td><td class="n">${money(bkk.start)}</td><td class="n">—</td>${c$(bkk.net)}<td class="n">${money(bkk.exp)}</td><td class="n"><strong>${money(bkk.roll)}</strong></td><td class="n">${money(bkk.avail)}</td></tr>` + rows.map((r) => `<tr><td><strong>${esc(r.n)}</strong>${r.c ? `<div class="note">${esc(r.c)}</div>` : ''}</td><td class="n">${money(r.a.start)}</td>${c$(r.a.adj)}${c$(r.a.net)}<td class="n">${money(r.a.risk)}</td><td class="n"><strong>${money(r.a.bal)}</strong></td><td class="n">${money(r.a.avail)}</td></tr>`).join('');
  const sel = $('#fWho');
  if (document.activeElement !== sel) {
    const sig = Object.keys(users).join();
    if (sel.dataset.sig !== sig) { sel.dataset.sig = sig; const cur = sel.value; sel.innerHTML = Object.entries(users).map(([u, p]) => `<option value="${esc(u)}">${esc(p.name || u)}</option>`).join(''); if (cur) sel.value = cur; }
  }
  $('#fundN').textContent = 'Book Bucks only. Post a deposit or withdrawal to adjust a player account. Players see it on their Funds tab right away.';
}
$('#fundF').addEventListener('submit', async (e) => {
  e.preventDefault();
  const uid = $('#fWho').value, amtC = toC(+$('#fAmt').value);
  if (!uid || !amtC) { $('#fErr').textContent = 'Pick a player and an amount.'; return; }
  try {
    const w = writeBatch(db);
    w.set(doc(db, 'funds/' + newId('f')), { uid, name: users[uid]?.name || '', amtC, note: $('#fNote').value.trim(), at: Date.now() });
    w.update(doc(db, 'users/' + uid), { adjC: increment(amtC) });
    await w.commit();
    $('#fAmt').value = ''; $('#fNote').value = ''; $('#fErr').textContent = '';
    toast(`Posted ${sgn(amtC / 100)} to ${users[uid]?.name || 'the player'}.`);
  } catch (x) { $('#fErr').textContent = 'Could not save: ' + errMsg(x); }
});

/* ---------- help center ---------- */
const FAQ = [
  ['Is this real money?', 'No. THE BOOK is a demo. Everything is in Book Bucks, nothing is deposited or paid out, and no real money is wagered.'],
  ['How do I place a bet?', 'Open Games, tap a price (spread, total or moneyline) to put it on the slip, enter your stake and press Place bet. The stake is held from your available balance until the game ends.'],
  ['What are spread, total and moneyline?', 'Moneyline is a bet on who wins. The spread gives one team a head start (for example -3.5 means that team must win by 4 or more). The total is a bet on the combined score going over or under a number.'],
  ['How are payouts calculated?', 'Prices are American odds. With +150 a 100 BB stake wins 150. With -150 you risk 150 to win 100. Your stake is returned on a win. The calculator on this page does the math for any price.'],
  ['Where do the odds come from?', "Lines are the DraftKings odds through ESPN, exactly as DraftKings posts them, and they move when DraftKings moves. The book can run promotions that replace a line; those are marked promo."],
  ['How often are odds and scores updated?', 'Scores and game info update live. Betting prices refresh every few minutes. A bet is always paid at the price on your slip when you placed it.'],
  ["Why can't I bet on a game that has started?", 'Betting closes at the start of a game. Live games show the score and game information only.'],
  ['Can I change or cancel a bet?', 'A bet cannot be changed and there is no cash out. You can cancel an open bet until the game starts, and the stake returns to your balance.'],
  ['When does a bet settle?', 'Automatically within a few minutes of the game going final, using the official final score. Winning bets pay out, losing bets forfeit the stake, and a push (the score lands exactly on the line) returns the stake.'],
  ['Why is my available balance lower than my funds?', 'Stakes on open bets are held until they settle. Funds shows your balance, what is on open bets and what is available to bet.'],
  ['What is the largest bet I can place?', 'Your stake cannot exceed your available balance, and a bet can only be taken if the book can cover its payout. If a stake is too large the slip tells you.'],
  ['How do I get more Book Bucks?', 'Ask the book owner. Deposits and withdrawals they post appear on your Funds tab.'],
  ['I forgot my password.', 'On the sign-in screen, choose Forgot password and enter your email. You will get a link to set a new one. Check your spam folder if it does not arrive.'],
  ['Who can see my bets?', 'You and the book owner. Other players cannot see your bets or your balance.'],
  ['What are player props?', 'Bets on one player\'s numbers, like a quarterback\'s passing yards or a guard\'s points, over or under a line. Tap Player props on an NFL or NBA game. Prop prices refresh every few hours, so they can be a little behind the sportsbooks. They settle from the final ESPN box score, and if the player does not play the bet is a push.'],
  ['What is the Helper on each game?', "Tap Helper, or the lean shown under a game, for a plain-English breakdown of that game: what the spread, total and moneyline mean, what the odds imply, and a data lean for each bet type with the reasons shown (the market line, ESPN's matchup predictor, season records and scoring, plus injuries and line moves). Leans are automated estimates for entertainment, not advice, and they are often wrong."],
  ['What if a game is postponed or the result looks wrong?', 'Use Contact support below and explain the bet. The book owner reviews it and decides how to resolve it.'],
];
const RULES = ['Bets are placed only on games that have not started and are final once placed.', 'Prices are fixed at the moment a bet is placed. Later line moves do not change it.', 'There is no cash out and no editing a bet. You may cancel before the game starts.', 'Bets settle on the official final score including overtime unless the game says otherwise.', 'A push returns the stake. Postponed or cancelled games are reviewed by the book owner.', "Your stake must fit within your available balance and the book's capacity at the time of the bet.", 'The book owner may pause betting, adjust a balance for corrections or void a bet in case of error.', 'Book Bucks are play money with no cash value.'];
function renderHelp() {
  if (!$('#faqList').dataset.done) {
    $('#faqList').dataset.done = '1';
    $('#faqList').innerHTML = FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('');
    $('#rulesList').innerHTML = RULES.map((r) => `<li>${esc(r)}</li>`).join('');
    calc();
  }
  const mine = Object.entries(msgs).filter(([, m]) => user && m.uid === user.uid).sort((a, b) => ms(b[1].at) - ms(a[1].at));
  $('#supMine').innerHTML = mine.length ? '<h3 style="margin:14px 0 6px">Your messages</h3>' + mine.map(([, m]) => `<div class="fi"><span>${esc(m.text)}</span><span class="note" style="white-space:nowrap">${m.done ? 'Handled' : 'Sent'}</span></div>`).join('') : '';
}
function calc() {
  const r = ratioOf($('#cOdds').value), st = +$('#cStake').value;
  if (!r || !(st > 0)) { $('#calcOut').innerHTML = '<div class="kg"><b>–</b><span>Enter odds like -110 or +150</span></div>'; return; }
  const p = 1 / (1 + r);
  $('#calcOut').innerHTML = [[money(r2(st * r)), 'Profit if it wins'], [money(r2(st * (1 + r))), 'Total return'], [(p * 100).toFixed(1) + '%', 'Break-even chance']].map(([v, l]) => `<div class="kg"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
}
$('#cOdds').addEventListener('input', calc);
$('#cStake').addEventListener('input', calc);
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-go]');
  if (!a) return;
  const id = a.dataset.go;
  setTimeout(() => { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
});
$('#supGo').addEventListener('click', async () => {
  const q = $('#supQ').value.trim(), out = $('#supA');
  if (!q) return;
  out.hidden = false;
  if (!user) { out.textContent = 'Sign in first so the book owner knows who you are.'; return; }
  $('#supGo').disabled = true;
  try {
    await setDoc(doc(db, 'msgs/' + newId('m')), { uid: user.uid, name: (ME?.name || 'Player').slice(0, 30), text: q, at: serverTimestamp(), done: false });
    ntfy(`${ME?.name || 'A player'}: ${q.slice(0, 140)}`, 'THE BOOK: support message');
    $('#supQ').value = '';
    out.textContent = 'Sent. The book owner will get back to you.'; toast('Message sent to the book owner.');
  } catch (x) { out.textContent = 'Could not send: ' + errMsg(x); }
  $('#supGo').disabled = false;
});

/* ---------- intro ---------- */
(function () {
  const el = $('#intro'), ids = ['sc0', 'sc1', 'sc2', 'sc3', 'sc4'], T = [0, 2000, 4000, 6000, 8000];
  let timers = [], open = false, from = null;
  const tl = [['Chiefs @ Bengals', '+120'], ['Titans @ Lions', '-598'], ['Bucks @ Grizzlies', '-8.5'], ['Magic @ 76ers', '-135'], ['Rams @ 49ers', '-250'], ['Bills @ Packers', '+122'], ['Celtics @ Nets', '+276'], ['Texas @ Miami', '-115']];
  const tick = tl.map(([a, b]) => `<span>${a}<b>${b}</b></span>`).join('');
  $('#itrack').innerHTML = tick + tick;
  const show = (n) => ids.forEach((id, i) => $('#' + id).classList.toggle('on', i === n));
  function count() {
    let a = 0, b = 0; const A = $('#iA'), B = $('#iB'), R = $('#iRes');
    A.textContent = 0; B.textContent = 0; R.textContent = 'live'; R.className = '';
    const t = setInterval(() => {
      a += Math.random() < 0.6 ? 2 + (Math.random() < 0.4 ? 1 : 0) : 0; b += Math.random() < 0.5 ? 2 : 0;
      A.textContent = a; B.textContent = b;
      if (a >= 78) { clearInterval(t); A.textContent = 78; B.textContent = Math.min(b, 74); R.textContent = 'Won'; R.className = 'w'; }
    }, 95);
    timers.push({ stop: () => clearInterval(t) });
  }
  function close() {
    if (!open) return;
    open = false; timers.forEach((t) => (t.stop ? t.stop() : clearTimeout(t))); timers = [];
    el.hidden = true; document.removeEventListener('keydown', key);
    if (from && from.focus) try { from.focus(); } catch (_) {}
  }
  function key(e) { if (e.key === 'Escape') close(); else if (e.key === 'Enter' && $('#sc4').classList.contains('on')) close(); }
  function play() {
    open = true; from = document.activeElement; el.hidden = false; document.addEventListener('keydown', key); $('#introGo').focus();
    const bar = $('#iprog'); bar.className = ''; void bar.offsetWidth;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { show(4); return; }
    show(-1); bar.className = 'run';
    T.forEach((t, i) => timers.push(setTimeout(() => { show(i); if (i === 3) count(); }, t + 50)));
  }
  $('#introSkip').addEventListener('click', close);
  $('#introGo').addEventListener('click', close);
  document.addEventListener('click', (e) => { if (e.target.closest('[data-intro]')) { e.preventDefault(); play(); } });
  let seen = false;
  try { seen = localStorage.getItem('tb_intro') === '1'; } catch (_) {}
  if (!seen) { try { localStorage.setItem('tb_intro', '1'); } catch (_) {} setTimeout(play, 150); }
})();

/* ---------- admin render ---------- */
function renderKpis() {
  const open = bets.filter((b) => b.status === 'Open'), lv = open.filter((b) => gameById(b.gameId)?.state === 'in');
  const bkk = bank(), k$ = (v) => (v < 0 ? '−' : '') + Math.abs(Math.round(v)).toLocaleString() + ' BB';
  $('#kpis').innerHTML = [[k$(bkk.roll), 'book bankroll'], [k$(bkk.exp), 'book at risk'], [k$(bkk.avail), 'book can cover'], [open.length, 'open bets'], [lv.length, 'live now']].map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
}
function lineBtn(g, btype, pick, top, sub, line, odds) {
  if (g.state !== 'pre' || g.locked) return '<span class="ln off">–</span>';
  return `<button type="button" class="ln" data-g="${esc(g.id)}" data-t="${btype}" data-p="${pick}" data-l="${esc(line ?? '')}" data-o="${esc(odds ?? '')}">${esc(top)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
}
function cmpRows(a, b) {
  const m = new Map();
  for (const [l, v] of a || []) m.set(l, [v, '']);
  for (const [l, v] of b || []) { const e = m.get(l) || ['', '']; e[1] = v; m.set(l, e); }
  return [...m].map(([l, [x, y]]) => `<tr><td>${esc(x)}</td><td>${esc(l)}</td><td>${esc(y)}</td></tr>`).join('');
}
function plTable(grp) {
  return `<div class="scroll"><table class="tight"><thead><tr><th>${esc(grp.n || 'Players')}</th>${grp.lb.map((l) => `<th class="n">${esc(l)}</th>`).join('')}</tr></thead><tbody>${grp.r.map((r) => `<tr class="${r[1] ? 'starter' : ''}"><td>${esc(r[0])}${r[1] ? ' ★' : ''}</td>${grp.lb.map((_, i) => `<td class="n">${esc(r[2 + i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
// ESPN game summary -> compact detail (same fields as the old hourly job)
function parseDetail(d) {
  const h = d.header || {}, comp = (h.competitions || [{}])[0], gi = d.gameInfo || {}, v = gi.venue || {}, ad = v.address || {};
  const out = { venue: v.fullName || '', city: [ad.city, ad.state].filter(Boolean).join(', ') };
  const w = gi.weather;
  if (w && w.temperature != null) out.wx = `${w.temperature}F` + (w.precipitation != null ? `, ${w.precipitation}% precip` : '');
  out.tv = (comp.broadcasts || d.broadcasts || []).map((b) => b.media?.shortName).filter(Boolean).join(', ');
  const ids = {}, rec = {};
  for (const c of comp.competitors || []) {
    ids[c.team.id] = c.homeAway;
    const r = (c.record || []).filter((x) => x.type === 'total').map((x) => x.displayValue);
    rec[c.homeAway] = r[0] || '';
  }
  out.rec = rec;
  const ts = {};
  for (const t of d.boxscore?.teams || []) ts[t.homeAway || ids[t.team.id] || ''] = (t.statistics || []).map((x) => [x.label, x.displayValue]).slice(0, 12);
  out.ts = ts;
  const cats = {};
  for (const tl of d.leaders || []) {
    const sd = ids[tl.team?.id];
    for (const cat of (tl.leaders || []).slice(0, 3)) {
      const a = (cat.leaders || [{}])[0];
      if (a.athlete) (cats[cat.displayName] ??= {})[sd] = `${a.athlete.shortName || ''} ${a.displayValue || ''}`.trim();
    }
  }
  out.ld = Object.entries(cats).map(([k, v2]) => [k, v2.away || '', v2.home || '']).slice(0, 4);
  const inj = {};
  for (const t of d.injuries || []) inj[ids[t.team?.id]] = (t.injuries || []).map((i) => [i.athlete?.shortName || '', i.athlete?.position?.abbreviation || '', i.status || '']).slice(0, 6);
  out.inj = inj;
  const pr = d.predictor;
  if (pr && pr.homeTeam && pr.awayTeam) out.pred = { home: pr.homeTeam.gameProjection, away: pr.awayTeam.gameProjection };
  const l5 = {};
  for (const t of d.lastFiveGames || []) l5[ids[t.team?.id]] = (t.events || []).map((e) => `${e.gameResult || ''} ${e.score || ''} ${e.atVs || ''} ${e.opponent?.abbreviation || ''}`).slice(0, 5);
  out.l5 = l5;
  const pl = {};
  for (const t of d.boxscore?.players || []) {
    const gs = [];
    for (const grp of (t.statistics || []).slice(0, 6)) {
      const rows = [];
      for (const a of grp.athletes || []) { if (a.didNotPlay) continue; rows.push([a.athlete?.shortName || a.athlete?.displayName || '', a.starter ? 1 : 0, ...(a.stats || [])]); }
      if (rows.length) gs.push({ n: (grp.name || '').replace(/^./, (c) => c.toUpperCase()), lb: grp.labels || [], r: rows.slice(0, 10) });
    }
    pl[ids[t.team?.id]] = gs;
  }
  out.pl = pl;
  return out;
}
async function loadDet(g) {
  if (!dets[g.id] || Date.now() - dets[g.id].at > 60e3) {
    try { const r = await fetch(summaryUrl(LEAGUES[g.lg], g.id)); dets[g.id] = { at: Date.now(), d: parseDetail(await r.json()) }; } catch (_) { /* show what we have */ }
  }
}
async function openGame(id) {
  const g = gameById(id);
  if (!g) return;
  $('#gBody').innerHTML = '<p class="muted">Loading game info…</p>';
  if (!$('#dGame').open) $('#dGame').showModal();
  await loadDet(g);
  const d = dets[id]?.d, lv = g.state === 'in', fin = g.state === 'post';
  const t = new Date(g.start).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  let h = `<div class="gd"><h2 style="margin:0">${esc(g.away)} at ${esc(g.home)}</h2><p class="muted" style="margin:4px 0 0">${esc(LG[g.lg] || '')} · ${esc(lv ? g.detail : fin ? g.detail || 'Final' : t)}${d && d.venue ? ' · ' + esc(d.venue) + (d.city ? ', ' + esc(d.city) : '') : ''}${d && d.tv ? ' · TV: ' + esc(d.tv) : ''}${d && d.wx ? ' · ' + esc(d.wx) : ''}</p>`;
  if (g.state !== 'pre') h += `<div class="kgrid" style="margin:10px 0"><div class="kg"><b>${esc(g.as)}</b><span>${esc(g.away)}${d?.rec?.away ? ' (' + esc(d.rec.away) + ')' : ''}</span></div><div class="kg"><b>${esc(g.hs)}</b><span>${esc(g.home)}${d?.rec?.home ? ' (' + esc(d.rec.home) + ')' : ''}</span></div></div>`;
  else if (d?.rec) h += `<p style="margin:6px 0 0"><strong>${esc(g.away)}</strong> ${esc(d.rec.away || '')} · <strong>${esc(g.home)}</strong> ${esc(d.rec.home || '')}</p>`;
  if (!d) { h += '<p class="muted">Game info could not load right now. Try again in a minute.</p></div>'; $('#gBody').innerHTML = h; return; }
  const hasPl = d.pl && ((d.pl.away || []).length || (d.pl.home || []).length);
  if (lv || fin) {
    h += `<h3>${lv ? 'Live box score' : 'Final box score'}</h3><table class="cmp"><thead><tr><th>${esc(g.away)}</th><th></th><th class="n">${esc(g.home)}</th></tr></thead><tbody>${cmpRows(d.ts?.away, d.ts?.home)}</tbody></table>`;
    if (hasPl) for (const sd of ['away', 'home']) for (const grp of d.pl[sd] || []) h += `<h3>${esc(sd === 'away' ? g.away : g.home)}${grp.n ? ' · ' + esc(grp.n) : ''}</h3>` + plTable(grp);
    h += '<p class="note">Starters are marked ★.</p>';
  } else {
    if (hasPl) { h += '<h3>Starting lineups</h3>'; for (const sd of ['away', 'home']) { const st = (d.pl[sd] || []).flatMap((gr) => gr.r.filter((r) => r[1]).map((r) => r[0])); if (st.length) h += `<p style="margin:2px 0"><strong>${esc(sd === 'away' ? g.away : g.home)}:</strong> ${esc([...new Set(st)].join(', '))}</p>`; } }
    else h += '<h3>Starting lineups</h3><p class="muted" style="margin:0">ESPN hasn\'t posted starters yet. They usually appear shortly before the game.</p>';
    if (d.pred) h += `<h3>ESPN matchup predictor</h3><p style="margin:0">${esc(g.away)} ${esc(d.pred.away)}% · ${esc(g.home)} ${esc(d.pred.home)}%</p>`;
    if ((d.ts?.away || []).length) h += `<h3>Season stats</h3><table class="cmp"><thead><tr><th>${esc(g.away)}</th><th></th><th class="n">${esc(g.home)}</th></tr></thead><tbody>${cmpRows(d.ts.away, d.ts.home)}</tbody></table>`;
    if ((d.ld || []).length) h += `<h3>Team leaders</h3><table class="tight"><thead><tr><th></th><th>${esc(g.away)}</th><th>${esc(g.home)}</th></tr></thead><tbody>${d.ld.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</tbody></table>`;
    const inj = d.inj || {};
    if ((inj.away || []).length || (inj.home || []).length) h += '<h3>Injuries</h3>' + ['away', 'home'].map((sd) => ((inj[sd] || []).length ? `<p style="margin:2px 0"><strong>${esc(sd === 'away' ? g.away : g.home)}:</strong> ${esc(inj[sd].map((i) => `${i[0]} (${i[1]}, ${i[2]})`).join('; '))}</p>` : '')).join('');
    const l5 = d.l5 || {};
    if ((l5.away || []).length || (l5.home || []).length) h += '<h3>Last five games</h3>' + ['away', 'home'].map((sd) => ((l5[sd] || []).length ? `<p style="margin:2px 0"><strong>${esc(sd === 'away' ? g.away : g.home)}:</strong> ${esc(l5[sd].join(' · '))}</p>` : '')).join('');
  }
  h += '<p class="note">Source: ESPN.</p></div>';
  $('#gBody').innerHTML = h;
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-det]'); if (b) openGame(b.dataset.det); });

/* ---------- game helper (plain-language numbers + data lean; Book Bucks, not advice) ---------- */
// Analyse the prices actually offered here: line sheet lines and odds when present, raw DraftKings otherwise.
function helpGame(g) {
  const x = { ...g }, p = g.px || {};
  if (p.spread_home) x.spread = p.spread_home.line;
  if (p.total_over) x.ou = p.total_over.line;
  return x;
}
// Game details for the helper: fetched in the background for games starting within 36 hours, a few at a time.
const detQ = new Set();
let detBusy = 0, detTimer = 0;
function queueDet(g) {
  if (dets[g.id] || detQ.has(g.id) || Date.parse(g.start) - Date.now() > 36 * 36e5) return;
  detQ.add(g.id);
  const run = async () => {
    if (detBusy >= 3) { setTimeout(run, 400); return; }
    detBusy++;
    try { await loadDet(g); } finally { detBusy--; }
    clearTimeout(detTimer); detTimer = setTimeout(() => { if (!$('#v-board').hidden) renderBoard(); }, 800);
  };
  run();
}
function hchip(g) {
  if (g.state !== 'pre') return '';
  queueDet(g);
  try {
    const t = HELP.chip(HELP.analyze(helpGame(g), dets[g.id]?.d || null, { px: g.px }));
    return t ? `<button type="button" class="hchip" data-help="${esc(g.id)}">${esc(t)}</button>` : '';
  } catch (_) { return ''; }
}
async function openHelp(id) {
  const g = gameById(id);
  if (!g) return;
  $('#hBody').innerHTML = '<p class="muted">Loading the numbers…</p>';
  if (!$('#dHelp').open) $('#dHelp').showModal();
  await loadDet(g);
  const g2 = gameById(id) || g;
  try { $('#hBody').innerHTML = HELP.html(helpGame(g2), dets[id]?.d || null, { px: g2.px }); } catch (_) { $('#hBody').innerHTML = '<p class="muted">The helper could not load for this game.</p>'; }
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-help]'); if (b) openHelp(b.dataset.help); });

const BOOKS = ['DraftKings', 'FanDuel', 'Kalshi', 'Novig', 'Polymarket'];
function baseOdds(b) {
  const g = rawGame(b.gameId);
  if (!g || !b.btype) return '';
  if (b.btype === 'ml') return (b.pick === 'home' ? g.hml : g.aml) || '';
  if (b.btype === 'spread') { if (g.spread == null) return ''; const sp = +g.spread; if (b.pick === 'home' && +b.line === sp) return g.hso || ''; if (b.pick === 'away' && +b.line === -sp) return g.aso || ''; return ''; }
  if (b.btype === 'total') { if (g.ou == null || +b.line !== +g.ou) return ''; return (b.pick === 'over' ? g.oo : g.uo) || ''; }
  return '';
}
const custR = (b) => (b.stakeA > 0 ? b.stakeB / b.stakeA : 1);
const edgeOf = (b, odds, stake) => { const r = ratioOf(odds); return r ? r2(stake * (r - custR(b))) : null; };
const needHedge = () => bets.filter((b) => b.b === BOOK && b.uid && b.status === 'Open' && !hedges[b.id]);
function hedgeResult(b, h) {
  if (!h || h.skip) return { label: h?.skip ? 'Not hedged' : '', v: null };
  const r = ratioOf(h.odds) || 0;
  if (b.status === 'Won') return { label: 'Outside bet won', v: r2(h.stake * r - b.stakeB) };
  if (b.status === 'Lost') return { label: 'Outside bet lost, friend covers', v: 0 };
  if (b.status === 'Push') return { label: 'Push', v: 0 };
  if (b.status === 'Cancelled') return { label: 'Cancelled', v: 0 };
  return { label: 'Waiting on result', v: null, ifWin: r2(h.stake * r - b.stakeB) };
}
function renderHedge() {
  const q = needHedge().sort((a, b) => (Date.parse(a.start) || 9e15) - (Date.parse(b.start) || 9e15)), n = q.length;
  document.title = (n ? '(' + n + ') ' : '') + 'THE BOOK';
  $('#hedgeTab').textContent = 'Hedge desk' + (n ? ' (' + n + ')' : '');
  $('#hdBanner').innerHTML = n ? `<strong style="color:var(--acc)">${n} bet${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} hedging.</strong> <span class="muted">Sorted by game start time.</span>` : '<strong>All caught up.</strong> <span class="muted">No open friend bets are waiting for a hedge.</span>';
  let owedUn = 0, locked = 0, realized = 0, hedgedOpen = 0;
  for (const b of q) owedUn += b.stakeB;
  const done = bets.filter((b) => b.b === BOOK && hedges[b.id] && !hedges[b.id].skip);
  for (const b of done) { const r = hedgeResult(b, hedges[b.id]); if (r.v != null) realized += r.v; else if (r.ifWin != null) { locked += r.ifWin; hedgedOpen++; } }
  $('#hdK').innerHTML = [[n, 'Need hedging'], [money(owedUn), 'Unhedged: you pay if they win'], [hedgedOpen, 'Hedged, waiting'], [sgn(r2(locked)), 'Profit if all hedged bets win'], [sgn(r2(realized)), 'Realized hedge result']].map(([v, l]) => `<div class="kg"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  if (!document.activeElement?.closest('#hdQ')) {
    // Keep what was picked or typed in each row when the table refreshes in the background.
    const keep = {};
    document.querySelectorAll('#hdQ tr[data-hb]').forEach((tr) => { keep[tr.dataset.hb] = { book: tr.querySelector('.hb-book').value, odds: tr.querySelector('.hb-odds').value, live: tr.querySelector('.hb-live').innerHTML, cls: tr.querySelector('.hb-live').className }; });
    $('#hdQ').innerHTML = q.length ? q.map((b) => {
      const base = baseOdds(b), started = b.start && Date.parse(b.start) <= Date.now(), be = base ? edgeOf(b, base, b.stakeA) : null;
      const when = b.start ? new Date(b.start).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
      return `<tr data-hb="${esc(b.id)}"><td class="n">${esc(b.no)}</td><td><strong>${esc(b.a)}</strong>: ${esc(b.pickLabel || b.terms)}<div class="note">${esc(b.gameLabel || '')}</div></td><td>${esc(when)}${started ? ' <span class="st Disputed">started</span>' : ''}</td><td class="n">${money(b.stakeA)} / ${money(b.stakeB)}<div class="note">${esc(b.odds || '')}</div></td><td>${base ? `DraftKings ${esc(base)}<div class="note ${be >= 0 ? 'pos' : 'neg'}">edge ${sgn(be)} vs friend's price</div>` : '<span class="muted">Enter what you see</span>'}</td><td><div style="display:grid;gap:6px"><button class="sm" type="button" data-best>Best price</button><select class="hb-book" aria-label="Outside book">${BOOKS.map((x) => `<option>${x}</option>`).join('')}</select><input class="hb-odds" placeholder="Odds, e.g. -105 or +120" value="${esc(base)}" aria-label="Outside odds"><div class="note hb-edge"></div><div class="note hb-live"></div></div></td><td><div class="acts"><button class="sm pri" type="button" data-hedge="${esc(b.id)}">Mark hedged</button><button class="sm" type="button" data-skip="${esc(b.id)}">Skip</button></div></td></tr>`;
    }).join('') : '<tr><td colspan="7" class="muted">Nothing waiting.</td></tr>';
    document.querySelectorAll('#hdQ tr[data-hb]').forEach((tr) => {
      const k = keep[tr.dataset.hb];
      if (k) { tr.querySelector('.hb-book').value = k.book; tr.querySelector('.hb-odds').value = k.odds; tr.querySelector('.hb-live').innerHTML = k.live; tr.querySelector('.hb-live').className = k.cls; }
      updEdge(tr);
    });
  }
  $('#hdD').innerHTML = done.length ? done.sort((a, b) => b.num - a.num).map((b) => {
    const h = hedges[b.id], r = hedgeResult(b, h);
    return `<tr><td class="n">${esc(b.no)}</td><td>${esc(b.a)}: ${esc(b.pickLabel || b.terms)}</td><td>${esc(h.book)} ${esc(h.odds)}</td><td class="n">${money(h.stake)}</td><td>${esc(r.label)}</td><td class="n ${r.v > 0 ? 'pos' : r.v < 0 ? 'neg' : ''}">${r.v != null ? sgn(r.v) : r.ifWin != null ? 'wins ' + sgn(r.ifWin) : ''}</td></tr>`;
  }).join('') : '<tr><td colspan="6" class="muted">No hedges logged yet.</td></tr>';
}
function updEdge(tr) {
  const b = bets.find((x) => x.id === tr.dataset.hb);
  if (!b) return;
  const o = tr.querySelector('.hb-odds').value.trim(), e = edgeOf(b, o, b.stakeA), el = tr.querySelector('.hb-edge');
  el.className = 'note hb-edge ' + (e == null ? '' : e > 0 ? 'pos' : e < 0 ? 'neg' : '');
  el.textContent = e == null ? '' : e > 0 ? `Edge: you keep ${money(e)} if they win` : e < 0 ? `Warning: you'd lose ${money(-e)} if they win. Shop for better odds.` : 'Break even if they win';
}
document.addEventListener('input', (e) => { const tr = e.target.closest('#hdQ tr[data-hb]'); if (tr && e.target.classList.contains('hb-odds')) updEdge(tr); });
/* Live odds from other books (The Odds API, free key saved in House controls). */
// Pull the 32-character key out of whatever was pasted (people often paste a whole line from the email).
function oaKeyOf(v) { v = String(v || '').trim(); return ((v.match(/[a-f0-9]{32}/i) || [])[0] || v).slice(0, 100); }
const OA_SPORT = { nfl: 'americanfootball_nfl', ncaaf: 'americanfootball_ncaaf', ncaab: 'basketball_ncaab', nba: 'basketball_nba', mlb: 'baseball_mlb' };
const OA_BOOK = { DraftKings: ['draftkings'], FanDuel: ['fanduel'], Kalshi: ['kalshi'], Novig: ['novig'], Polymarket: ['polymarket_us', 'polymarket'] };
let oaLeft = '';
const OA_MKT = { ml: 'h2h', spread: 'spreads', total: 'totals' };
// One lookup = one sport + one market (1 credit) and returns every book. Cached 10 minutes, also across reloads.
async function oaSport(lg, mkt) {
  const sk = OA_SPORT[lg], ck = 'oa:' + sk + ':' + mkt;
  try { const c = JSON.parse(sessionStorage.getItem(ck) || 'null'); if (c && Date.now() - c.at < 10 * 60e3) return c.data; } catch (_) {}
  const url = `https://api.the-odds-api.com/v4/sports/${sk}/odds/?markets=${mkt}&oddsFormat=american&bookmakers=${Object.values(OA_BOOK).flat().join(',')}&apiKey=${encodeURIComponent(oaKeyOf(house.oddsKey))}`;
  const r = await fetch(url);
  oaLeft = r.headers.get('x-requests-remaining') || oaLeft;
  if (r.status === 401) throw new Error('The Odds API key was not accepted. Check it in House controls.');
  if (r.status === 429 || r.status === 422) throw new Error('Out of free Odds API credits for this month, or the request was refused.');
  if (!r.ok) throw new Error('Odds service error ' + r.status);
  const data = await r.json();
  try { sessionStorage.setItem(ck, JSON.stringify({ at: Date.now(), data })); } catch (_) {}
  return data;
}
const nrm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const nameHit = (full, short) => { const f = nrm(full), s = nrm(short); return !!s && (f === s || f.startsWith(s + ' ') || f.includes(' ' + s + ' ') || f.endsWith(' ' + s) || f.startsWith(s)); };
function oaFind(list, g) {
  const t = Date.parse(g.start) || 0;
  return list.find((ev) => Math.abs(Date.parse(ev.commence_time) - t) < 6 * 3600e3 && nameHit(ev.home_team, g.home) && nameHit(ev.away_team, g.away))
    || list.find((ev) => Math.abs(Date.parse(ev.commence_time) - t) < 6 * 3600e3 && (nameHit(ev.home_team, g.home) || nameHit(ev.away_team, g.away)));
}
const fmtAm = (n) => (n > 0 ? '+' : '') + n;
const fmtPt = (b, p) => (b.btype === 'spread' && p > 0 ? '+' : '') + p;
// The price one book offers on this bet's side, and whether it's the same line.
function oaQuote(b, ev, book) {
  const bk = OA_BOOK[book].map((k) => (ev.bookmakers || []).find((x) => x.key === k)).find(Boolean);
  if (!bk) return null;
  const team = b.pick === 'home' ? ev.home_team : ev.away_team, m = (bk.markets || []).find((x) => x.key === OA_MKT[b.btype]);
  const o = m && m.outcomes.find((x) => (b.btype === 'total' ? x.name.toLowerCase() === b.pick : x.name === team));
  if (!o) return null;
  return { book, price: o.price, point: o.point, same: b.btype === 'ml' || o.point == null || +o.point === +b.line };
}
async function oaEvent(b) {
  const g = rawGame(b.gameId);
  if (b.btype === 'prop') throw new Error('Live odds lookups cover game lines only. Type the player prop price you see.');
  if (!g || !OA_SPORT[g.lg] || !OA_MKT[b.btype]) throw new Error('Live odds only work for bets on a listed game. Type the odds you see.');
  const ev = oaFind(await oaSport(g.lg, OA_MKT[b.btype]), g);
  if (!ev) throw new Error('This game is not in the odds feed right now (it may have started).');
  return ev;
}
const leftTxt = () => (oaLeft ? ' ' + oaLeft + ' free credits left this month.' : '');
async function showBookOdds(tr) {
  const b = bets.find((x) => x.id === tr.dataset.hb), book = tr.querySelector('.hb-book').value, inp = tr.querySelector('.hb-odds'), el = tr.querySelector('.hb-live');
  if (!b || !el) return;
  el.className = 'note hb-live';
  if (book === 'DraftKings' && !house.oddsKey) { inp.value = baseOdds(b); el.textContent = ''; updEdge(tr); return; }
  if (!OA_BOOK[book]) { inp.value = ''; updEdge(tr); el.textContent = 'Type the odds you see on their app.'; return; }
  if (!house.oddsKey) { el.textContent = 'Add your free Odds API key in GOD MODE, House controls, to see this book live.'; return; }
  inp.value = ''; updEdge(tr);
  el.textContent = `Loading ${book}…`;
  try {
    const q = oaQuote(b, await oaEvent(b), book);
    if (!q) { el.textContent = `${book} has no ${b.btype === 'ml' ? 'moneyline' : b.btype} posted for this game.`; return; }
    inp.value = fmtAm(q.price); updEdge(tr);
    el.textContent = `${book} live: ${fmtAm(q.price)}${q.point != null ? ' at ' + fmtPt(b, q.point) : ''}.${q.same ? '' : ` Different line from the bet (${fmtPt(b, b.line)}).`}${leftTxt()}`;
    if (!q.same) el.classList.add('neg');
  } catch (x) { el.textContent = errMsg(x); }
}
async function bestPrice(tr) {
  const b = bets.find((x) => x.id === tr.dataset.hb), el = tr.querySelector('.hb-live');
  if (!b || !el) return;
  el.className = 'note hb-live';
  if (!house.oddsKey) { el.textContent = 'Add your free Odds API key in GOD MODE, House controls, first.'; return; }
  el.textContent = 'Checking all books…';
  try {
    const ev = await oaEvent(b), qs = Object.keys(OA_BOOK).map((k) => oaQuote(b, ev, k)).filter(Boolean);
    const same = qs.filter((q) => q.same).sort((x, y) => ratioOf(fmtAm(y.price)) - ratioOf(fmtAm(x.price)));
    if (!same.length) { el.textContent = qs.length ? 'No book has this exact line. ' + qs.map((q) => `${q.book} ${fmtAm(q.price)} at ${fmtPt(b, q.point)}`).join(', ') + '.' : 'No book has odds posted for this bet yet.'; return; }
    const best = same[0];
    tr.querySelector('.hb-book').value = best.book;
    tr.querySelector('.hb-odds').value = fmtAm(best.price); updEdge(tr);
    const others = qs.filter((q) => q !== best).map((q) => `${q.book} ${fmtAm(q.price)}${q.same ? '' : ' at ' + fmtPt(b, q.point)}`);
    el.innerHTML = `<strong>Best: ${esc(best.book)} ${esc(fmtAm(best.price))}</strong>${others.length ? ' · ' + esc(others.join(', ')) : ''}.${esc(leftTxt())}`;
  } catch (x) { el.textContent = errMsg(x); }
}
document.addEventListener('click', (e) => { const bp = e.target.closest('[data-best]'); if (bp) bestPrice(bp.closest('tr')); });
document.addEventListener('change', (e) => { const tr = e.target.closest('#hdQ tr[data-hb]'); if (tr && e.target.classList.contains('hb-book')) showBookOdds(tr); });
document.addEventListener('click', async (e) => {
  const h = e.target.closest('[data-hedge]'), sk = e.target.closest('[data-skip]');
  if (!h && !sk) return;
  const id = (h || sk).dataset.hedge || (h || sk).dataset.skip, b = bets.find((x) => x.id === id), tr = (h || sk).closest('tr');
  if (!b) return;
  try {
    if (sk) { await setDoc(doc(db, 'hedges/' + id), { skip: true, at: Date.now() }); return; }
    const odds = tr.querySelector('.hb-odds').value.trim().replace('−', '-');
    if (!ratioOf(odds)) { status('Enter the outside odds first, like -105 or +120.'); return; }
    await setDoc(doc(db, 'hedges/' + id), { book: tr.querySelector('.hb-book').value, odds, stake: b.stakeA, r: ratioOf(odds), at: Date.now() });
    toast(`Hedge logged: ${tr.querySelector('.hb-book').value} ${odds}.`);
  } catch (x) { status('Could not save hedge: ' + errMsg(x)); }
});

function renderBank() {
  if (isPlayer()) {
    const m = myBal();
    $('#bankCard').innerHTML = `<div class="bar" style="margin:0"><h3 style="margin:0">Your BB</h3><span class="note">Book Bucks only${isAdm ? ' · preview: betting is off for the owner account' : ''}</span></div><div class="bar" style="margin:6px 0 0"><span><strong class="pos">${money(m.avail)}</strong> left to bet</span><span><strong>${money(m.risk)}</strong> on open bets</span></div>`;
    return;
  }
  const bkk = bank(), pct = bkk.roll > 0 ? Math.min(100, (bkk.exp / bkk.roll) * 100) : 100;
  $('#bankCard').innerHTML = `<div class="bar" style="margin:0 0 8px"><h3 style="margin:0">The Book</h3><span class="note">Starting bankroll ${money(bkk.start)} · ${bkk.net >= 0 ? 'up' : 'down'} ${money(Math.abs(bkk.net))} on settled bets · odds match DraftKings exactly</span></div>
<div class="track" style="height:14px"><i style="left:0;width:${pct}%;background:var(--acc)"></i></div>
<div class="bar" style="margin:6px 0 0"><span><strong>${money(bkk.exp)}</strong> at risk on open bets</span><span><strong class="${bkk.avail > 0 ? 'pos' : 'neg'}">${money(Math.max(0, bkk.avail))}</strong> left to cover new bets</span></div>`;
}
function liveText(b, g) {
  if (b.status !== 'Open' || !g || g.state === 'pre') return '';
  if (b.btype === 'prop') return g.state === 'in' ? ' · <span class="livepill">in progress</span>' : ' · <span class="livepill">final, settling…</span>';
  const r = grade(b, g), who = r === 'Won' ? b.a : r === 'Lost' ? b.b : null;
  return g.state === 'in' ? ` · <span class="livepill ${r === 'Push' ? '' : 'pos'}">${who ? esc(who) + ' winning' : 'dead even'}</span>` : ' · <span class="livepill">final, settling…</span>';
}
function renderBoard() {
  renderBank();
  const all = games();
  const lgs = Object.keys(LG).filter((k) => all.some((g) => g.lg === k));
  $('#lgChips').innerHTML = ['all', ...lgs].map((k) => `<button type="button" class="chip" data-lg="${k}" aria-pressed="${lg === k}">${k === 'all' ? 'All' : LG[k]}</button>`).join('');
  const now = Date.now();
  const pl0 = isPlayer(), mineG = new Set(vb().map((b) => b.gameId));
  let hiddenN = 0;
  // Friends only see games they can bet on, games in progress or just finished, and games they have a bet on.
  const shown = (g) => { if (!pl0 || mineG.has(g.id) || g.state !== 'pre' || Object.keys(g.px).length) return true; hiddenN++; return false; };
  const list = all.filter((g) => (lg === 'all' || g.lg === lg) && (g.state !== 'post' || now - Date.parse(g.start) < 36e5 * 30) && shown(g)).sort((x, y) => (x.state === 'in' ? -1 : 0) - (y.state === 'in' ? -1 : 0) || Date.parse(x.start) - Date.parse(y.start));
  const more = hiddenN ? `<p class="note" style="margin:18px 0 0">${hiddenN} more game${hiddenN === 1 ? '' : 's'} will show here once odds are posted.</p>` : '';
  if (!list.length) { $('#gameList').innerHTML = `<div class="empty">${Object.keys(gdocs).length ? 'No games with odds for this league right now. Check back soon.' : 'No games loaded yet. They appear a few minutes after the book is set up.'}</div>` + more; return; }
  const byDay = {};
  for (const g of list) { const k = g.state === 'in' ? 'Live now' : new Date(g.start).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }); (byDay[k] ??= []).push(g); }
  const pl = isPlayer();
  const cell = (g, key, btype, pick, top) => {
    const p = g.px[key];
    if (p) return lineBtn(g, btype, pick, top(p), btype === 'ml' ? (g.promo ? 'promo' : '') : p.odds + (g.promo ? ' promo' : ''), p.line, p.odds);
    if (pl || g.state !== 'pre' || g.locked) return '<span class="ln off">–</span>';
    return lineBtn(g, btype, pick, btype === 'ml' ? 'Win' : btype === 'spread' ? 'Spread' : pick === 'over' ? 'Over' : 'Under', btype === 'ml' ? 'pick' : 'set line', btype === 'ml' ? null : 0, btype === 'ml' ? '' : '-110');
  };
  $('#gameList').removeAttribute('aria-busy');
  $('#gameList').innerHTML = Object.entries(byDay).map(([day, gs]) => `<div class="day">${esc(day)}</div><div class="games">${gs.map((g) => {
    const t = new Date(g.start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const nProps = propCount(g);
    const info = `<button type="button" class="sm" data-det="${esc(g.id)}" style="min-height:28px;margin-left:8px">Info</button>` + (g.state === 'pre' ? `<button type="button" class="sm" data-help="${esc(g.id)}" style="min-height:28px;margin-left:6px">Helper</button>` : '') + (nProps ? `<button type="button" class="sm" data-props="${esc(g.id)}" style="min-height:28px;margin-left:6px">Player props (${nProps})</button>` : '');
    const hdr = g.state === 'in' ? `<span class="live">${esc(g.detail)}</span> <span class="note">· betting closed</span>` : g.state === 'post' ? `<span>${esc(g.detail || 'Final')}</span>` : g.locked ? `<span>${esc(t)}</span> <span class="note">· starting, betting closed</span>` : `<span>${esc(t)}</span>`;
    const showSc = g.state !== 'pre';
    const lead = (s) => (showSc && ((s === 'a' && g.as > g.hs) || (s === 'h' && g.hs > g.as)) ? ' lead' : '');
    const gb = vb().filter((b) => b.gameId === g.id && b.status !== 'Cancelled');
    return `<div class="g"><div class="gh"><span>${hdr}${info}</span><span>${esc(LG[g.lg] || g.lg)}${g.book ? ' · ' + esc(g.book) : ''}</span></div>
<div class="lines"><span></span><span class="hd">Spread</span><span class="hd">Total</span><span class="hd">Money</span>
<div class="team${lead('a')}"><span class="tn">${logo(g.al)}<span>${esc(g.away)}</span></span>${showSc ? `<span class="sc">${esc(g.as)}</span>` : ''}</div>
${cell(g, 'spread_away', 'spread', 'away', (p) => fmtLine(p.line))}
${cell(g, 'total_over', 'total', 'over', (p) => 'O ' + p.line)}
${cell(g, 'ml_away', 'ml', 'away', (p) => p.odds)}
<div class="team${lead('h')}"><span class="tn">${logo(g.hl)}<span>${esc(g.home)}</span></span>${showSc ? `<span class="sc">${esc(g.hs)}</span>` : ''}</div>
${cell(g, 'spread_home', 'spread', 'home', (p) => fmtLine(p.line))}
${cell(g, 'total_under', 'total', 'under', (p) => 'U ' + p.line)}
${cell(g, 'ml_home', 'ml', 'home', (p) => p.odds)}
</div>${hchip(g)}${gb.length ? `<div class="gbets">${gb.map((b) => `${esc(b.no)} ${esc(b.a)}: ${esc(b.pickLabel)} vs ${esc(b.b)}${liveText(b, g)}`).join('<br>')}</div>` : ''}</div>`;
  }).join('')}</div>`).join('') + more;
}
/* ---------- player props ---------- */
// Line sheet entries prop_<pick>: { line, odds, r, n (player), s (stat), o (over/under), sd (a/h), bk }.
const propKeys = (g) => Object.keys(g.px || {}).filter((k) => k.startsWith('prop_'));
const propCount = (g) => propKeys(g).filter((k) => k.endsWith('_o')).length;
let propsStat = 'all';
function renderProps(id) {
  const g = gameById(id);
  if (!g) return;
  const keys = propKeys(g);
  if (!keys.length) { $('#pBody').innerHTML = `<h2 style="margin:0">${esc(g.away)} at ${esc(g.home)}</h2><p class="muted">Player props for this game are closed.</p>`; return; }
  const stats = (PROP_STATS[g.lg] || []).filter((st) => keys.some((k) => g.px[k].s === st.s));
  if (propsStat !== 'all' && !stats.some((st) => st.s === propsStat)) propsStat = 'all';
  // One row per player and stat: Over and Under side by side.
  const rows = {};
  for (const k of keys) {
    const p = g.px[k];
    if (propsStat !== 'all' && p.s !== propsStat) continue;
    const base = k.slice(5).replace(/_[ou]$/, '');
    (rows[base] ??= { n: p.n, s: p.s, sd: p.sd, line: p.line, bk: p.bk })[p.o] = k.slice(5);
  }
  const order = Object.fromEntries(stats.map((st, i) => [st.s, i]));
  const bySide = { a: [], h: [], '': [] };
  for (const r of Object.values(rows)) (bySide[r.sd] || bySide['']).push(r);
  const btn = (pick) => { if (!pick) return '<span class="ln off">–</span>'; const p = g.px['prop_' + pick]; return lineBtn(g, 'prop', pick, (p.o === 'over' ? 'O ' : 'U ') + p.line, p.odds, p.line, p.odds); };
  const books = new Set(Object.values(rows).map((r) => r.bk));
  let h = `<h2 style="margin:0">${esc(g.away)} at ${esc(g.home)}: player props</h2>`;
  h += `<div class="chips" style="margin:10px 0 4px">${[['all', 'All'], ...stats.map((st) => [st.s, st.lab])].map(([k, l]) => `<button type="button" class="chip" data-pstat="${esc(k)}" data-pg="${esc(g.id)}" aria-pressed="${propsStat === k}">${esc(l)}</button>`).join('')}</div>`;
  for (const [sd, label] of [['a', g.away], ['h', g.home], ['', 'Other players']]) {
    const list = bySide[sd].sort((x, y) => x.n.localeCompare(y.n) || order[x.s] - order[y.s]);
    if (!list.length) continue;
    h += `<h3>${esc(label)}</h3><div class="scroll"><table class="tight props"><tbody>${list.map((r) => `<tr><td><strong>${esc(r.n)}</strong><div class="note">${esc(propLabel(r.s))}</div></td><td>${btn(r.over)}</td><td>${btn(r.under)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  h += `<p class="note">Prices are ${books.has('consensus') ? (books.size > 1 ? 'DraftKings where posted, otherwise the market average' : 'the market average across sportsbooks') : 'DraftKings'} (SportsGameOdds), refreshed every few hours, so they can trail the live market. Bets settle from ESPN's final box score. A player who does not play is a push.</p>`;
  $('#pBody').innerHTML = h;
}
function openProps(id) { propsStat = 'all'; renderProps(id); if (!$('#dProps').open) $('#dProps').showModal(); }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-props]');
  if (b) { openProps(b.dataset.props); return; }
  const c = e.target.closest('[data-pstat]');
  if (c) { propsStat = c.dataset.pstat; renderProps(c.dataset.pg); }
});

function statusLabel(b) { return b.status === 'Won' ? 'Won · ' + b.a : b.status === 'Lost' ? 'Lost · ' + b.b + ' won' : b.status; }
function renderBets() {
  const fs = $('#fStatus').value, ft = $('#fText').value.trim().toLowerCase();
  const list = bets.filter((b) => (!fs || b.status === fs) && (!ft || [b.a, b.b, b.terms, b.pickLabel, b.gameLabel, b.no].join(' ').toLowerCase().includes(ft))).sort((x, y) => y.num - x.num);
  $('#rows').innerHTML = list.length ? list.map((b) => {
    const g = b.gameId ? gameById(b.gameId) : null;
    const mk = /^https:\/\//.test(b.market || '') ? ` · <a href="${esc(b.market)}" target="_blank" rel="noopener">market</a>` : '';
    const disp = b.status === 'Disputed' ? `<div class="note">${esc(b.a)}: ${esc(b.claimA)}<br>${esc(b.b)}: ${esc(b.claimB)}</div>` : '';
    const lv = g && g.state === 'in' && b.status === 'Open' ? `<div class="livepill pos">${esc(g.away)} ${esc(g.as)}, ${esc(g.home)} ${esc(g.hs)} · ${esc(g.detail)}${((r) => (r === 'Won' ? ' · ' + esc(b.a) + ' winning' : r === 'Lost' ? ' · ' + esc(b.b) + ' winning' : ' · even'))(grade(b, g))}</div>` : '';
    const started = b.start && Date.parse(b.start) <= Date.now(), isOpen = b.status === 'Open', locked = !(isOpen || b.status === 'Disputed');
    const acts = locked ? '<span class="note">Locked</span>' : `<button class="sm" type="button" data-act="settle" data-id="${esc(b.id)}">Settle</button>${isOpen ? `<button class="sm" type="button" data-act="dispute" data-id="${esc(b.id)}">Dispute</button>` : ''}${isOpen ? `<button class="sm" type="button" data-act="cancel" data-id="${esc(b.id)}">${started ? 'Void' : 'Cancel'}</button>` : ''}`;
    return `<tr><td class="n">${esc(b.no)}</td><td>${fmtD(b.date)}</td><td><strong>${esc(b.a)}</strong> vs <strong>${esc(b.b)}</strong>${b.uid ? '<div class="note">player account</div>' : ''}</td><td>${b.gameLabel ? `<div class="note">${esc(b.gameLabel)}</div>` : ''}${esc(b.terms)}${b.result ? `<div class="note">${esc(b.result)}</div>` : ''}${lv}</td><td class="n">${money(b.stakeA)} / ${money(b.stakeB)}${b.odds ? '<br><span class="note">' + esc(b.odds) + '</span>' : ''}${mk}</td><td>${esc(b.due)}</td><td><span class="st ${esc(b.status)}">${esc(statusLabel(b))}</span>${disp}</td><td><div class="acts">${acts}</div></td></tr>`;
  }).join('') : `<tr><td colspan="8" class="muted">${bets.length ? 'No bets match.' : 'No bets yet. Pick a line on the Games tab or add a custom bet.'}</td></tr>`;
}
function renderPeople() {
  const n = nets(), ents = Object.entries(n).sort((a, b) => b[1] - a[1]), max = Math.max(1, ...ents.map((e) => Math.abs(e[1])));
  $('#bars').innerHTML = ents.length ? ents.map(([k, v]) => { const w = (Math.abs(v) / max) * 50; return `<div class="brow"><span>${esc(k)}</span><div class="track"><i style="left:${v >= 0 ? 50 : 50 - w}%;width:${w}%;background:${v >= 0 ? 'var(--pos)' : 'var(--neg)'}"></i><i class="mid"></i></div><span class="amt ${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${sgn(v)}</span></div>`; }).join('') : '<p class="muted">Add members in House controls, or log a bet.</p>';
  const p = settleUp(n);
  $('#pays').innerHTML = p.length ? p.map(([f, t, x]) => `<div class="pay"><span>${esc(f)} pays ${esc(t)}</span><span>${money(x)}</span></div>`).join('') : '<p class="muted">Everyone is square.</p>';
  $('#prow').innerHTML = people().sort().map((nm) => {
    let c = 0, w = 0, l = 0, pu = 0, o = 0, risk = 0, wag = 0;
    for (const b of bets) {
      const isA = b.a === nm, isB = b.b === nm;
      if ((!isA && !isB) || b.status === 'Cancelled') continue;
      c++; const mine = isA ? b.stakeA : b.stakeB;
      if (b.status === 'Open' || b.status === 'Disputed') { o++; risk += mine; }
      else { wag += mine; if (b.status === 'Push') pu++; else if ((b.status === 'Won') === isA) w++; else l++; }
    }
    const v = n[nm] || 0, dw = duesOwed(nm);
    return `<tr><td><strong>${esc(nm)}</strong></td><td class="n">${c}</td><td class="n">${w}-${l}-${pu}</td><td class="n">${o}</td><td class="n">${money(risk)}</td><td class="n">${money(wag)}</td><td class="n ${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${sgn(v)}</td><td class="n ${dw > 0 ? 'neg' : ''}">${money(dw)}</td></tr>`;
  }).join('') || '<tr><td colspan="8" class="muted">No one yet.</td></tr>';
}
function renderDues() {
  const c = cfg(), mem = c.members;
  if (document.activeElement?.closest('#cfgF') == null) {
    $('#cMembers').value = mem.join(', '); $('#cAmt').value = c.dues || ''; $('#cStart').value = c.duesStart || ''; $('#cBank').value = c.bank;
    $('#cMax').value = c.maxBet || ''; $('#cPlay').value = c.play; $('#cPause').value = c.paused ? 'paused' : 'open'; $('#cOddsKey').value = house.oddsKey || '';
  }
  if (!mem.length || !c.dues || !c.duesStart) { $('#duesT').innerHTML = '<tbody><tr><td class="muted" style="text-align:start">Set the members, weekly amount and start week in House controls (GOD MODE) to start tracking dues.</td></tr></tbody>'; $('#duesNote').textContent = ''; return; }
  const cur = weekStart(new Date()), start = weekStart(pd(c.duesStart)), weeks = [];
  for (let i = 5; i >= 0; i--) { const w = new Date(cur); w.setDate(w.getDate() - 7 * (i + wOff * 6)); if (w >= start) weeks.push(w); }
  $('#duesT').innerHTML = `<thead><tr><th>Member</th>${weeks.map((w) => `<th>Wk of ${fmtD(iso(w))}</th>`).join('')}<th class="n">Owes</th></tr></thead><tbody>${mem.map((m) => `<tr><td><strong>${esc(m)}</strong></td>${weeks.map((w) => { const k = iso(w) + '_' + slug(m), p = !!dues[k]?.paid; return `<td><button type="button" class="tick" data-due="${esc(k)}" data-w="${iso(w)}" data-m="${esc(m)}" aria-pressed="${p}" aria-label="${esc(m)} paid week of ${fmtD(iso(w))}">${p ? 'Paid' : '—'}</button></td>`; }).join('')}<td class="n ${duesOwed(m) > 0 ? 'neg' : ''}">${money(duesOwed(m))}</td></tr>`).join('')}</tbody>`;
  const tot = Object.values(dues).filter((d) => d.paid).reduce((s, d) => s + (+d.amount || 0), 0);
  $('#duesNote').textContent = `${money(c.dues)} per person per week since the week of ${fmtD(iso(start))}. Collected so far: ${money(tot)}. Tap a week to mark it paid or unpaid.`;
  $('#prevW').disabled = false; $('#nextW').disabled = wOff <= 0;
}
function renderGod() {
  const bkk = bank();
  let handle = 0;
  for (const b of bets) { if (b.b !== BOOK || b.status === 'Cancelled') continue; handle += b.stakeA; }
  const openH = bets.filter((b) => b.b === BOOK && (b.status === 'Open' || b.status === 'Disputed'));
  const disp = bets.filter((b) => b.status === 'Disputed').length;
  $('#godK').innerHTML = [[money(bkk.roll), 'Bankroll now'], [sgn(bkk.net), 'House profit / loss'], [money(bkk.exp), 'At risk on open bets'], [money(Math.max(0, bkk.avail)), 'Left to cover'], [money(handle), 'Total bet against the house'], [openH.length, 'Open house bets'], [disp, 'Disputed bets'], [cfg().paused ? 'Paused' : 'Open', 'House betting']].map(([v, l]) => `<div class="kg"><b class="${l.startsWith('House profit') ? (bkk.net >= 0 ? 'pos' : 'neg') : ''}">${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  const ex = {};
  for (const b of openH) { const k = b.gameId || 'custom:' + b.id; const e = (ex[k] ??= { label: b.gameLabel || b.terms, n: 0, lose: 0, win: 0 }); e.n++; e.lose += b.stakeB; e.win += b.stakeA; }
  const exs = Object.values(ex).sort((a, b) => b.lose - a.lose);
  $('#expo').innerHTML = exs.length ? exs.map((e) => `<tr><td>${esc(e.label)}</td><td class="n">${e.n}</td><td class="n neg">${money(e.lose)}</td><td class="n pos">${money(e.win)}</td></tr>`).join('') : '<tr><td colspan="4" class="muted">No open bets against the house.</td></tr>';
  const ev = [];
  for (const b of bets) {
    if (b.createdAt) ev.push({ t: b.createdAt, b, s: 'Open' });
    if (b.settledAt) ev.push({ t: b.settledAt, b, s: b.status, auto: b.auto });
    if (b.cancelAt) ev.push({ t: b.cancelAt, b, s: 'Cancelled' });
  }
  ev.sort((a, b) => b.t - a.t);
  $('#feed').innerHTML = ev.length ? '<div class="feed">' + ev.slice(0, 12).map((e) => {
    const w = e.s === 'Open' ? `${esc(e.b.a)} bet ${money(e.b.stakeA)} vs ${esc(e.b.b)}` : e.s === 'Won' ? `${esc(e.b.ref)} ${esc(e.b.a)} won${e.auto ? ' (auto)' : ''}` : e.s === 'Lost' ? `${esc(e.b.ref)} ${esc(e.b.b)} won${e.auto ? ' (auto)' : ''}` : `${esc(e.b.ref)} ${esc(e.s)}`;
    return `<div class="fi"><span>${w}<br><span class="note">${esc(e.b.pickLabel || e.b.terms)}</span></span><span class="note" style="white-space:nowrap">${new Date(e.t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></div>`;
  }).join('') + '</div>' : '<p class="muted">Nothing yet.</p>';
  const ib = Object.entries(msgs).sort((a, b) => ms(b[1].at) - ms(a[1].at));
  $('#inbox').innerHTML = ib.length ? '<div class="feed">' + ib.slice(0, 20).map(([id, m]) => `<div class="fi"><span><strong>${esc(m.name)}</strong>: ${esc(m.text)}<br><span class="note">${esc(new Date(ms(m.at)).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span></span>${m.done ? '<span class="note">Handled</span>' : `<button class="sm" type="button" data-msgdone="${esc(id)}">Mark handled</button>`}</div>`).join('') + '</div>' : '<p class="muted">No messages.</p>';
  const tp = pub.ntfy;
  $('#alertInfo').innerHTML = tp ? `<ol class="steps" style="margin:0 0 10px"><li>Install the free <strong>ntfy</strong> app (App Store or Google Play) and allow notifications.</li><li>In the app tap <strong>+</strong>, paste this topic name, and tap <strong>Subscribe</strong>. Leave the server as ntfy.sh.</li><li>Tap <strong>Send test alert</strong> below. It should pop up on your phone within a few seconds.</li></ol><p style="margin:0 0 10px;display:flex;gap:8px;flex-wrap:wrap;align-items:center"><code class="topic">${esc(tp)}</code><button type="button" class="sm" data-ntfycopy>Copy topic</button><button type="button" class="sm pri" data-ntfytest>Send test alert</button></p><p class="note" style="margin:0">Or open <a href="https://ntfy.sh/${esc(encodeURIComponent(tp))}" target="_blank" rel="noopener">ntfy.sh/${esc(tp)}</a> on any device. Keep the topic private; anyone with it can read the alerts.</p>` : '<p class="muted" style="margin:0">Alerts turn on once the NTFY_TOPIC secret is set in GitHub and the job has run.</p>';
  $('#godP').innerHTML = people().filter((p) => !isBook(p)).sort().map((nm) => {
    let c = 0, o = 0, risk = 0, vh = 0, vf = 0, last = '';
    for (const b of bets) {
      const isA = b.a === nm, isB = b.b === nm;
      if ((!isA && !isB) || b.status === 'Cancelled') continue;
      c++; if (b.date > last) last = b.date;
      const other = isA ? b.b : b.a;
      if (b.status === 'Open' || b.status === 'Disputed') { o++; risk += isA ? b.stakeA : b.stakeB; }
      let d = 0;
      if (b.status === 'Won') d = isA ? b.stakeB : -b.stakeB; else if (b.status === 'Lost') d = isA ? -b.stakeA : b.stakeA;
      if (other === BOOK) vh += d; else vf += d;
    }
    const tot = r2(vh + vf), dw = duesOwed(nm), c$ = (v) => `<td class="n ${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${sgn(r2(v))}</td>`;
    return `<tr><td><strong>${esc(nm)}</strong></td><td class="n">${c}</td><td class="n">${o}</td><td class="n">${money(risk)}</td>${c$(vh)}${c$(vf)}${c$(tot)}<td class="n ${dw > 0 ? 'neg' : ''}">${money(dw)}</td><td>${fmtD(last)}</td><td><button class="sm" type="button" data-who="${esc(nm)}">Bets</button></td></tr>`;
  }).join('') || '<tr><td colspan="10" class="muted">No players yet.</td></tr>';
}
document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-ntfycopy]')) {
    try { await navigator.clipboard.writeText(pub.ntfy); toast('Topic copied. Paste it in the ntfy app.'); } catch (_) { toast('Press and hold the topic name to copy it.'); }
    return;
  }
  const tb = e.target.closest('[data-ntfytest]');
  if (tb) {
    tb.disabled = true;
    const ok = await ntfy('Test alert from THE BOOK. If you can read this on your phone, alerts are working.', 'THE BOOK: test alert');
    toast(ok ? 'Test alert sent. Check your phone.' : 'Could not reach the alert service. Check your connection and try again.');
    tb.disabled = false;
    return;
  }
  const m = e.target.closest('[data-msgdone]');
  if (m) { try { await updateDoc(doc(db, 'msgs/' + m.dataset.msgdone), { done: true }); } catch (x) { status(errMsg(x)); } return; }
  const w = e.target.closest('[data-who]');
  if (!w) return;
  $('#fText').value = w.dataset.who; $('#fStatus').value = ''; location.hash = 'bets';
});

/* ---------- promos and settings ---------- */
const pFields = { pSp: 'spread', pOu: 'ou', pAso: 'aso', pHso: 'hso', pOo: 'oo', pUo: 'uo', pAml: 'aml', pHml: 'hml' };
function fillPromo() {
  const id = $('#pG').value, g = rawGame(id);
  if (!g) return;
  const f = { ...g, ...(promos[id]?.f || {}) };
  for (const [el, k] of Object.entries(pFields)) $('#' + el).value = f[k] ?? '';
}
function renderPromo() {
  const sel = $('#pG'), cur = sel.value;
  const list = games().filter((g) => g.state === 'pre').sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const sig = list.map((g) => g.id).join();
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.innerHTML = list.map((g) => `<option value="${esc(g.id)}">${esc(LG[g.lg] || '')} · ${esc(g.away)} at ${esc(g.home)} · ${esc(new Date(g.start).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</option>`).join('');
    if (list.some((g) => g.id === cur)) sel.value = cur;
    if (document.activeElement?.closest('#promoF') == null) fillPromo();
  }
  const actv = list.filter((g) => promos[g.id]);
  $('#pList').innerHTML = actv.length ? '<strong>Active promos</strong>' + actv.map((g) => `<div class="fi"><span>${esc(g.away)} at ${esc(g.home)}</span><span class="note">promo</span></div>`).join('') : '<p class="note" style="margin:0">No promos running.</p>';
}
// Rewrite the bettable line sheet for one game right away (the job also does this every run).
function lineDoc(id, promo) {
  const g = rawGame(id), ln = lines[id];
  if (!g || !ln) return null;
  return { px: buildPx(g, cfg().boost, promo), promo: !!promo };
}
$('#pG').addEventListener('change', fillPromo);
$('#promoF').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('#pG').value, f = {};
  for (const [el, k] of Object.entries(pFields)) {
    const v = $('#' + el).value.trim();
    if (v === '') continue;
    if (k === 'spread' || k === 'ou') { const n = +v; if (!isFinite(n)) { $('#pErr').textContent = 'Lines must be numbers.'; return; } f[k] = n; }
    else { if (!ratioOf(v)) { $('#pErr').textContent = 'Odds look like -110 or +150.'; return; } f[k] = v.replace('−', '-'); }
  }
  if (!Object.keys(f).length) { $('#pErr').textContent = 'Enter at least one number.'; return; }
  try {
    const w = writeBatch(db), promo = { on: true, f, at: Date.now() };
    w.set(doc(db, 'promos/' + id), promo);
    const ld = lineDoc(id, promo);
    if (ld) w.update(doc(db, 'lines/' + id), ld);
    await w.commit();
    $('#pErr').textContent = '';
  } catch (x) { $('#pErr').textContent = 'Could not save: ' + errMsg(x); }
});
$('#pClear').addEventListener('click', async () => {
  const id = $('#pG').value;
  if (!promos[id]) return;
  try {
    const w = writeBatch(db);
    w.set(doc(db, 'promos/' + id), { on: false, at: Date.now() });
    const ld = lineDoc(id, null);
    if (ld) w.update(doc(db, 'lines/' + id), ld);
    await w.commit();
  } catch (x) { $('#pErr').textContent = 'Could not clear: ' + errMsg(x); }
});
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-due]');
  if (!t) return;
  const k = t.dataset.due, p = !dues[k]?.paid;
  t.disabled = true;
  try { await setDoc(doc(db, 'dues/' + k), { week: t.dataset.w, name: t.dataset.m, paid: p, amount: p ? cfg().dues : 0, at: Date.now() }); } catch (x) { status('Could not save dues: ' + errMsg(x)); }
  t.disabled = false;
});
$('#prevW').addEventListener('click', () => { wOff++; renderDues(); });
$('#nextW').addEventListener('click', () => { wOff = Math.max(0, wOff - 1); renderDues(); });
$('#cfgF').addEventListener('submit', async (e) => {
  e.preventDefault();
  const mem = [...new Set($('#cMembers').value.split(',').map((s) => s.trim()).filter(Boolean))];
  const boost = 0, boostChanged = boost !== cfg().boost; // odds always match DraftKings exactly
  try {
    const w = writeBatch(db);
    w.set(doc(db, 'config/public'), { ...pub, playC: Math.max(0, toC(+$('#cPlay').value || 0)), boost, maxWinC: toC(+$('#cMax').value || 0), paused: $('#cPause').value === 'paused' });
    w.set(doc(db, 'config/house'), { ...house, members: mem, dues: r2(+$('#cAmt').value || 0), duesStart: $('#cStart').value || '', bankC: toC(+$('#cBank').value || 0), oddsKey: oaKeyOf($('#cOddsKey').value) });
    await w.commit();
    if (boostChanged) {
      // Re-price every upcoming game now rather than waiting for the next job run.
      let wb = writeBatch(db), n = 0;
      for (const id of Object.keys(lines)) {
        if (lines[id].state !== 'pre') continue;
        const g = rawGame(id);
        if (!g) continue;
        wb.update(doc(db, 'lines/' + id), { px: buildPx(g, boost, promos[id] || null) });
        if (++n % 400 === 0) { await wb.commit(); wb = writeBatch(db); }
      }
      await wb.commit();
    }
    $('#cErr').textContent = ''; document.activeElement?.blur(); toast('Settings saved.');
  } catch (x) { $('#cErr').textContent = 'Could not save: ' + errMsg(x); }
});
$('#fStatus').addEventListener('change', renderBets);
$('#fText').addEventListener('input', renderBets);

/* ---------- render + routing ---------- */
function render() {
  if (!user) return;
  if (isPlayer()) { renderPlayer(); renderBoard(); renderFunds(); }
  else {
    renderGod(); renderPromo(); renderHedge(); renderFunds(); renderKpis(); renderBoard(); renderBets(); renderPeople(); renderDues();
    $('#peopleList').innerHTML = people().sort().map((k) => `<option value="${esc(k)}">`).join('');
  }
  $('#customBtn').hidden = isPlayer();
  $('#modeBtn').hidden = !isAdm;
  $('#modeBtn').textContent = mode === 'god' ? 'Preview player view' : 'Back to GOD MODE';
  renderHelp();
  $('#modeTag').innerHTML = isPlayer() ? (ME ? 'Signed in as <span class="god">' + esc(ME.name.toUpperCase()) + '</span>' + (isAdm ? ' · preview' : '') : isAdm ? 'Player preview' : 'Welcome') : 'Owner view <span class="god">GOD MODE</span>';
  route();
}
const views = ['god', 'hedge', 'board', 'bets', 'people', 'dues', 'mine', 'funds', 'help', 'join'];
function route() {
  if (!user) {
    // Signed out: the Help page (FAQ, rules, calculator, contact) still opens from the footer.
    const help = location.hash.slice(1) === 'help';
    $('#authBox').hidden = help; $('#app').hidden = !help; $('#helpBack').hidden = !help;
    for (const x of views) $('#v-' + x).hidden = !(help && x === 'help');
    if (help) $('#status').hidden = true;
    return;
  }
  $('#helpBack').hidden = true; $('#status').hidden = false;
  const pl = isPlayer(), ok = pl ? ['board', 'mine', 'funds'] : ['god', 'hedge', 'board', 'bets', 'people', 'dues', 'funds'], h = location.hash.slice(1);
  let v = ok.includes(h) || h === 'help' ? h : ok[0];
  if (pl && !ME && !isAdm && h !== 'help') v = 'join';
  for (const x of views) $('#v-' + x).hidden = x !== v;
  for (const a of document.querySelectorAll('#nav a')) {
    const k = a.getAttribute('href').slice(1);
    a.style.display = ok.includes(k) && !(pl && !ME && !isAdm) ? '' : 'none';
    if (k === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  document.querySelectorAll('.joinAmt').forEach((el) => { el.textContent = money(cfg().play); });
}
addEventListener('hashchange', () => { route(); if (!$('#app').hidden) window.scrollTo(0, 0); });
$('#modeBtn').addEventListener('click', () => { mode = mode === 'god' ? 'play' : 'god'; location.hash = ''; render(); });

/* ---------- bet slip ---------- */
function slipRatio() {
  if (!slip) return 1;
  const vsBook = isPlayer() || isBook($('#sB').value);
  if (slip.g && slip.p && vsBook) return slip.p.r;
  if (vsBook) return ratioOf(slip.g ? slip.odds || '-110' : $('#sOdds').value) || 1;
  return slip.g ? (slip.btype === 'ml' ? ratioOf(slip.odds) || 1 : 1) : 1;
}
function updSlip() {
  const pl = isPlayer(), vsBook = pl || isBook($('#sB').value), a = +$('#sSA').value, bkk = bank();
  $('#sSB').readOnly = vsBook;
  if (slip?.g) {
    if (slip.p) $('#sOdds').value = slip.p.odds + (slip.btype === 'prop' ? ` (${slip.p.bk === 'consensus' ? 'market average' : 'DraftKings'})` : slip.g.promo ? ' (promo)' : ' (DraftKings)');
    else if (!vsBook) $('#sOdds').value = slip.btype === 'ml' && slip.odds ? slip.odds : 'Even';
  }
  if (a > 0 && (vsBook || !$('#sSB').dataset.touched)) $('#sSB').value = (Math.round(toC(a) * slipRatio()) / 100).toFixed(2);
  if (pl) { const m = myBal(); $('#sCap').textContent = `You have ${money(m.avail)} available.`; return; }
  const capB = Math.max(0, cfg().maxBet ? Math.min(bkk.avail, cfg().maxBet) : bkk.avail), maxA = vsBook ? Math.floor((capB / slipRatio()) * 100) / 100 : null;
  $('#sCap').textContent = !vsBook ? '' : cfg().paused ? 'Betting against the house is paused right now.' : `The Book can pay out up to ${money(capB)} on this bet, so the most you can risk is ${money(maxA)}.`;
}
function openSlip(s) {
  slip = s;
  $('#fSlip').reset(); $('#sErr').textContent = '';
  const isG = !!s.g, pl = isPlayer();
  $('#slipSel').hidden = !isG; $('#customF').hidden = isG; $('#mktF').hidden = isG;
  $('#lineF').hidden = !isG || s.btype === 'ml' || !!s.p;
  $('#sTerms').required = !isG;
  $('#sOdds').readOnly = !!s.p;
  if (isG) {
    const g = s.g;
    $('#slipGame').innerHTML = `<span class="tls">${logo(g.al)}${logo(g.hl)}</span>${esc(`${LG[g.lg] || ''} · ${g.away} at ${g.home} · ${new Date(g.start).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`)}`;
    $('#sLine').value = s.line ?? '';
    $('#sDue').value = (s.btype === 'prop' ? 'Final stats, ' : 'Final score, ') + new Date(g.start).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    $('#slipT').textContent = 'Bet slip';
  } else { $('#slipT').textContent = 'Custom bet'; $('#sOdds').value = 'Even'; }
  $('#sB').value = BOOK;
  $('#abF').hidden = pl;
  $('label[for=sSA]').textContent = pl ? 'Your stake (BB)' : 'Bettor risks (BB)';
  $('label[for=sSB]').textContent = pl ? 'To win (BB)' : 'Against risks (BB)';
  $('.qmax').hidden = !pl;
  $('#sGo').disabled = pl && isAdm;
  $('#sGo').textContent = pl && isAdm ? 'Preview only' : 'Place bet';
  if (pl) { $('#sA').value = ME ? ME.name : ''; $('#sDue').readOnly = true; } else $('#sDue').readOnly = false;
  updPick(); updSlip();
  $('#dSlip').showModal();
  (pl ? $('#sSA') : $('#sA')).focus();
}
// Keep an open bet slip on the current price: if DraftKings moves while it is open, show the new price.
function slipLive() {
  if (!slip?.g || !slip.p || !$('#dSlip').open) return;
  const key = slip.btype + '_' + slip.pick, g = gameById(slip.g.id), np = g?.px?.[key];
  if (!np) { $('#sErr').textContent = 'Betting on this game just closed.'; $('#sGo').disabled = true; return; }
  if (np.odds === slip.p.odds && np.line === slip.p.line) return;
  const was = slip.p;
  slip.g = g; slip.p = np;
  updPick(); updSlip();
  $('#sErr').textContent = '';
  const lab = (p) => (slip.btype === 'ml' ? '' : pickLabelOf(g, slip.btype, slip.pick, p.line, p) + ' ') + p.odds;
  $('#sCap').textContent = `DraftKings moved: ${lab(was)} is now ${lab(np)}. ` + $('#sCap').textContent;
}
function pickLabel() { if (!slip?.g) return ''; const L = slip.p ? slip.p.line : +$('#sLine').value || 0; return pickLabelOf(slip.g, slip.btype, slip.pick, L, slip.p); }
function updPick() { if (slip?.g) $('#slipPick').textContent = pickLabel(); }
$('#sLine').addEventListener('input', updPick);
$('#sSA').addEventListener('input', updSlip);
document.addEventListener('click', (e) => {
  const q = e.target.closest('[data-q]');
  if (!q) return;
  let v = q.dataset.q;
  if (v === 'max') v = isPlayer() ? Math.max(0, myBal().avail) : '';
  if (v === '' || !(+v > 0)) return;
  $('#sSA').value = (+v).toFixed(2).replace(/\.00$/, ''); updSlip(); $('#sSA').focus();
});
$('#sB').addEventListener('input', updSlip);
$('#sSB').addEventListener('input', () => { if (!isBook($('#sB').value)) $('#sSB').dataset.touched = '1'; });
document.addEventListener('click', (e) => {
  const ln = e.target.closest('.ln');
  if (ln && ln.dataset.g) {
    const g = gameById(ln.dataset.g);
    if (!g) return;
    $('#sSB').dataset.touched = '';
    const p = g.px[ln.dataset.t + '_' + ln.dataset.p] || null;
    if (ln.dataset.t === 'prop' && !p) return;
    if ($('#dProps').open) $('#dProps').close();
    openSlip({ g, btype: ln.dataset.t, pick: ln.dataset.p, line: ln.dataset.l === '' ? null : +ln.dataset.l, odds: ln.dataset.o, p });
    return;
  }
  const ch = e.target.closest('[data-lg]');
  if (ch) { lg = ch.dataset.lg; renderBoard(); return; }
  const c = e.target.closest('[data-close]');
  if (c) c.closest('dialog').close();
});
$('#customBtn').addEventListener('click', () => { $('#sSB').dataset.touched = ''; openSlip({}); });
$('#fSlip').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#sErr'), pl = isPlayer();
  if (pl && isAdm) { err.textContent = 'This is a preview. The owner account cannot bet against itself.'; return; }
  const a = pl ? ME?.name || '' : $('#sA').value.trim(), b = pl ? BOOK : $('#sB').value.trim();
  if (!a || !b || a.toLowerCase() === b.toLowerCase()) { err.textContent = 'Pick two different people.'; return; }
  const riskC = toC($('#sSA').value), winC = pl || isBook(b) ? Math.round(riskC * slipRatio()) : toC($('#sSB').value);
  if (!(riskC > 0 && winC > 0)) { err.textContent = 'Enter what each side risks.'; return; }
  if (isBook(a)) { err.textContent = 'Put The Book in the Against box; the bettor is a person.'; return; }
  const c = cfg();
  if (isBook(b) && c.paused) { err.textContent = 'Betting against the house is paused right now.'; return; }
  if (isBook(b) && c.maxBet && winC > toC(c.maxBet)) { err.textContent = `The house pays out at most ${money(c.maxBet)} per bet. Lower the stake.`; return; }
  if (!pl && isBook(b)) { const bkk = bank(); if (winC / 100 > bkk.avail + 0.004) { err.textContent = `The Book can only cover ${money(Math.max(0, bkk.avail))} more right now. Lower the stake.`; return; } }
  if (pl) {
    if (!ME) { err.textContent = 'Finish setting up your account first.'; return; }
    if (!slip.g || slip.g.state !== 'pre' || !slip.p || Date.parse(slip.g.start) <= Date.now()) { err.textContent = 'This game has started, so betting is closed.'; return; }
    if (riskC > toC(myBal().avail)) { err.textContent = 'Not enough BB in your account for that bet.'; return; }
  }
  const mkt = $('#sMkt').value.trim();
  if (mkt && !/^https:\/\//.test(mkt)) { err.textContent = 'Market link must start with https://'; return; }
  const id = newId('b');
  const d = { a, b: isBook(b) ? BOOK : b, riskC, winC, odds: slip.p ? slip.p.odds : $('#sOdds').value.trim(), due: $('#sDue').value.trim().slice(0, 60), status: 'Open', createdAt: serverTimestamp(), date: iso(new Date()) };
  if (slip.g) {
    const g = slip.g;
    if (slip.btype !== 'ml' && !slip.p && $('#sLine').value === '') { err.textContent = 'Enter the line.'; return; }
    const line = slip.p ? slip.p.line : slip.btype === 'ml' ? 0 : +$('#sLine').value;
    Object.assign(d, { gameId: g.id, lg: g.lg, btype: slip.btype, pick: slip.pick, line, pickLabel: pickLabel(), gameLabel: `${LG[g.lg] || ''}: ${g.away} at ${g.home}`, start: g.start });
    if (slip.btype === 'prop') d.prop = { n: slip.p.n, s: slip.p.s, o: slip.p.o };
    const opp = slip.btype === 'prop' ? `${slip.p.o === 'over' ? 'Under' : 'Over'} ${line}` : slip.btype === 'total' ? (slip.pick === 'over' ? 'Under' : 'Over') + ' ' + line : (slip.pick === 'home' ? g.away : g.home) + (slip.btype === 'spread' ? ' ' + (line === 0 ? 'PK' : fmtLine(-line)) : ' to win');
    d.terms = slip.btype === 'prop'
      ? `${a} takes ${d.pickLabel}; ${d.b} takes ${opp}. Settles on the final box score; push if the player does not play.`
      : `${a} takes ${d.pickLabel}; ${d.b} takes ${opp}. Settles on the final score.`;
    if (pl) d.start = lines[g.id]?.startIso || g.start;
  } else {
    d.terms = $('#sTerms').value.trim();
    if (!d.terms) { err.textContent = 'Write the exact terms.'; return; }
    if (mkt) d.market = mkt;
  }
  $('#sGo').disabled = true;
  try {
    const w = writeBatch(db);
    if (pl) {
      d.uid = user.uid;
      w.set(doc(db, 'bets/' + id), d);
      w.update(doc(db, 'users/' + user.uid), { heldC: increment(riskC), lastBet: id });
      w.update(doc(db, 'config/bk'), { exposureC: increment(winC), lastBet: id });
    } else {
      w.set(doc(db, 'bets/' + id), d);
      if (d.b === BOOK) w.update(doc(db, 'config/bk'), { exposureC: increment(winC) });
    }
    await w.commit();
    if (pl) ntfy(`${a}: ${d.pickLabel} (${d.odds}) for ${money(riskC / 100)} to win ${money(winC / 100)}. ${d.gameLabel}`);
    $('#dSlip').close();
    toast(`Bet placed: ${d.pickLabel || 'custom bet'} · ${money(riskC / 100)} to win ${money(winC / 100)}`);
    location.hash = pl ? 'mine' : 'bets';
  } catch (x) { err.textContent = 'Could not place bet: ' + errMsg(x); }
  $('#sGo').disabled = false;
});

/* ---------- settle / dispute / cancel (owner) ---------- */
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const b = bets.find((x) => x.id === btn.dataset.id);
  if (!b) return;
  act = { kind: btn.dataset.act, b };
  $('#aErr').textContent = '';
  $('#aTerms').textContent = `${b.ref} · ${b.a} vs ${b.b}: ${b.terms}`;
  const body = $('#aBody');
  if (act.kind === 'settle') {
    $('#aT').textContent = 'Settle bet ' + b.ref; $('#aGo').textContent = 'Settle';
    const g = b.gameId ? gameById(b.gameId) : null, sugg = g && g.state === 'post' ? grade(b, g) : '';
    body.innerHTML = `<div style="display:grid;gap:12px"><div><label for="aRes">Result</label><select id="aRes"><option value="">Choose…</option><option value="Won">${esc(b.a)} won (gets ${money(b.stakeB)})</option><option value="Lost">${esc(b.b)} won (gets ${money(b.stakeA)})</option><option value="Push">Push, no money moves</option></select></div><div><label for="aNote">Final score or proof</label><input id="aNote"></div></div>`;
    if (sugg) { $('#aRes').value = sugg; $('#aNote').value = `Final: ${g.away} ${g.as}, ${g.home} ${g.hs} (ESPN)`; }
  } else if (act.kind === 'dispute') {
    $('#aT').textContent = 'Mark bet ' + b.ref + ' disputed'; $('#aGo').textContent = 'Mark disputed';
    body.innerHTML = `<div style="display:grid;gap:12px"><div><label for="aCA">${esc(b.a)}'s side</label><input id="aCA"></div><div><label for="aCB">${esc(b.b)}'s side</label><input id="aCB"></div></div>`;
  } else {
    $('#aT').textContent = 'Cancel bet ' + b.ref + '?'; $('#aGo').textContent = 'Cancel bet';
    body.innerHTML = '<p style="margin:0">It stays in the book marked Cancelled, the stake returns, and no money moves.</p>';
  }
  $('#dAct').showModal();
});
$('#fAct').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!act) return;
  const b = act.b;
  try {
    if (act.kind === 'settle') {
      const s = $('#aRes').value;
      if (!s) { $('#aErr').textContent = 'Choose a result.'; return; }
      await closeBet(b.id, s, { result: $('#aNote').value.trim(), auto: false });
    } else if (act.kind === 'dispute') {
      const ca = $('#aCA').value.trim(), cb = $('#aCB').value.trim();
      if (!ca || !cb) { $('#aErr').textContent = 'Record both sides.'; return; }
      await updateDoc(doc(db, 'bets/' + b.id), { status: 'Disputed', claimA: ca, claimB: cb });
    } else await closeBet(b.id, 'Cancelled');
    $('#dAct').close();
    toast(act.kind === 'settle' ? `Bet ${b.ref} settled.` : act.kind === 'dispute' ? `Bet ${b.ref} marked disputed.` : `Bet ${b.ref} cancelled.`);
  } catch (x) { $('#aErr').textContent = 'Could not save: ' + errMsg(x); }
});

/* ---------- live scores straight from ESPN ---------- */
let liveTimer = null;
async function pollLive() {
  clearTimeout(liveTimer);
  const now = Date.now(), todays = {};
  for (const g of games()) {
    const st = Date.parse(g.start);
    if (g.state === 'in' || (g.state === 'pre' && st - now < 20 * 60e3 && now - st < 6 * 36e5) || (g.state === 'post' && !g.done && now - st < 8 * 36e5)) {
      const day = new Date(st).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).replaceAll('-', '');
      (todays[g.lg] ??= new Set()).add(day);
    }
  }
  const jobs = [];
  for (const [l, days] of Object.entries(todays)) for (const ds of days) jobs.push(fetch(scoreboardUrl(LEAGUES[l], ds)).then((r) => r.json()).then((d) => {
    for (const e of d.events || []) { const g = parseGame(e); live[g.id] = { state: g.state, detail: g.detail, as: g.as, hs: g.hs, done: g.done }; }
  }).catch(() => {}));
  if (jobs.length) { await Promise.all(jobs); render(); autoSettle(); }
  liveTimer = setTimeout(pollLive, jobs.length ? 30e3 : 120e3);
}

/* ---------- data subscriptions ---------- */
function stopAll() { unsubs.forEach((u) => u()); unsubs = []; }
function sub(ref, fn) { unsubs.push(onSnapshot(ref, fn, (e) => status('Could not load: ' + errMsg(e) + ' Reload the page to try again.', true))); }
function start() {
  stopAll();
  const uid = user.uid;
  sub(doc(db, 'config/public'), (s) => { if (s.exists()) pub = { ...pub, ...s.data() }; render(); });
  sub(collection(db, 'games'), (s) => { gdocs = {}; for (const d of s.docs) gdocs[d.id] = d.data(); render(); pollLive(); });
  sub(collection(db, 'lines'), (s) => { lines = {}; for (const d of s.docs) lines[d.id] = d.data(); render(); slipLive(); });
  sub(collection(db, 'promos'), (s) => { promos = {}; for (const d of s.docs) { const v = d.data(); if (v && v.f && v.on !== false) promos[d.id] = v; } render(); });
  if (isAdm) {
    sub(doc(db, 'config/house'), (s) => { if (s.exists()) house = { ...house, ...s.data() }; render(); });
    sub(doc(db, 'config/bk'), (s) => { if (s.exists()) bk = s.data(); render(); });
    sub(collection(db, 'bets'), (s) => { rawBets = s.docs.map((d) => [d.id, d.data()]); rebuild(); render(); autoSettle(); });
    sub(collection(db, 'users'), (s) => { users = {}; for (const d of s.docs) users[d.id] = d.data(); ME = users[uid] || null; render(); });
    sub(collection(db, 'funds'), (s) => { funds = {}; for (const d of s.docs) funds[d.id] = d.data(); render(); });
    sub(collection(db, 'hedges'), (s) => { hedges = {}; for (const d of s.docs) hedges[d.id] = d.data(); render(); });
    sub(collection(db, 'dues'), (s) => { dues = {}; for (const d of s.docs) dues[d.id] = d.data(); render(); });
    sub(collection(db, 'msgs'), (s) => { msgs = {}; for (const d of s.docs) msgs[d.id] = d.data(); render(); });
  } else {
    sub(doc(db, 'users/' + uid), (s) => { ME = s.exists() ? s.data() : null; render(); });
    sub(query(collection(db, 'bets'), where('uid', '==', uid)), (s) => { rawBets = s.docs.map((d) => [d.id, d.data()]); rebuild(); render(); });
    sub(query(collection(db, 'funds'), where('uid', '==', uid)), (s) => { funds = {}; for (const d of s.docs) funds[d.id] = d.data(); render(); });
    sub(query(collection(db, 'msgs'), where('uid', '==', uid)), (s) => { msgs = {}; for (const d of s.docs) msgs[d.id] = d.data(); render(); });
  }
  status(isAdm ? 'Live. Scores update from ESPN; prices refresh every few minutes.' : 'Book Bucks only · scores live, prices refresh every few minutes', true);
}

/* ---------- auth ---------- */
const showAuth = (which) => { for (const [k, id] of [['in', '#inF'], ['up', '#upF'], ['fp', '#fpF']]) $(id).hidden = k !== which; };
document.addEventListener('click', (e) => { const a = e.target.closest('[data-auth]'); if (a) showAuth(a.dataset.auth); });
$('#forgotBtn').addEventListener('click', () => { $('#fpEmail').value = $('#inEmail').value; showAuth('fp'); });
$('#inF').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await signInWithEmailAndPassword(auth, $('#inEmail').value.trim(), $('#inPass').value); $('#inErr').textContent = ''; }
  catch (x) { $('#inErr').textContent = errMsg(x); }
});
async function makeAccount(name) {
  const p = await getDoc(doc(db, 'config/public'));
  const playC = p.exists() ? +p.data().playC || 0 : 0;
  await setDoc(doc(db, 'users/' + user.uid), { name, email: user.email || '', startC: playC, adjC: 0, netC: 0, heldC: 0, at: serverTimestamp() });
}
$('#upF').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#upName').value.trim();
  if (!name || isBook(name)) { $('#upErr').textContent = 'Pick a name.'; return; }
  try {
    pendingName = name;
    await createUserWithEmailAndPassword(auth, $('#upEmail').value.trim(), $('#upPass').value);
    $('#upErr').textContent = '';
  } catch (x) { pendingName = ''; $('#upErr').textContent = errMsg(x); }
});
$('#fpF').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await sendPasswordResetEmail(auth, $('#fpEmail').value.trim());
    $('#fpErr').className = 'ok'; $('#fpErr').textContent = 'Check your email for a link to set a new password.';
  } catch (x) { $('#fpErr').className = 'err'; $('#fpErr').textContent = errMsg(x); }
});
$('#joinF').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#jName').value.trim();
  if (!name || isBook(name)) { $('#jErr').textContent = 'Pick a name.'; return; }
  try { await makeAccount(name); $('#jErr').textContent = ''; location.hash = 'board'; }
  catch (x) { $('#jErr').textContent = 'Could not set up: ' + errMsg(x); }
});
$('#outBtn').addEventListener('click', () => signOut(auth));
onAuthStateChanged(auth, async (u) => {
  user = u; stopAll(); ME = null; rawBets = []; bets = []; users = {}; funds = {}; msgs = {}; hedges = {}; dues = {};
  $('#gate').hidden = true;
  if (!u) {
    isAdm = false;
    $('#authBox').hidden = false; $('#app').hidden = true; $('#nav').hidden = true; $('#kpis').hidden = true;
    $('#modeTag').textContent = 'Private book · friends only';
    showAuth('in');
    route();
    return;
  }
  $('#authBox').hidden = true; $('#app').hidden = false; $('#nav').hidden = false; $('#kpis').hidden = false;
  try { isAdm = (await getDoc(doc(db, 'admins/' + u.uid))).exists(); } catch (_) { isAdm = false; }
  mode = isAdm ? 'god' : 'play';
  if (pendingName) {
    try { await makeAccount(pendingName); } catch (x) { status('Could not set up your account: ' + errMsg(x)); }
    pendingName = '';
    location.hash = 'board';
  }
  start();
  render();
});
