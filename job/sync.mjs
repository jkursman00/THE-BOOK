// THE BOOK sync job (GitHub Actions, nearly nonstop: odds about every minute). Play credits only.
// 1. Seeds settings and the admin marker on first run.
// 2. Pulls ESPN scoreboards, writes games/{lg-date} and the bettable line sheet lines/{gameId}.
// 3. Adds player props (SportsGameOdds, see props.mjs) to the line sheet when SGO_API_KEY is set.
// 4. Settles open bets on finished games (player props from ESPN's box score).
// 5. Sends a backup ntfy alert when friend bets are waiting to be hedged.
// Env: FIREBASE_SA (service account JSON), ADMIN_EMAIL, and optional NTFY_TOPIC and SITE_URL.
// Without NTFY_TOPIC a private random topic is created on first run and shown in GOD MODE.
// For the emulator: FIRESTORE_EMULATOR_HOST + GCLOUD_PROJECT, and ESPN_FIXTURE_DIR to use saved files.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { LEAGUES, ODDK, parseGame, buildPx, grade, scoreboardUrl, settleDelta, finalText, BOOK, ratioOf, summaryUrl, sgoMatch, boxStats, gradeProp, propFinalText } from '../web/lib.js';
import { refreshProps, propsOn } from './props.mjs';

const emu = !!process.env.FIRESTORE_EMULATOR_HOST;
let projectId;
if (emu) {
  projectId = process.env.GCLOUD_PROJECT || 'demo-thebook';
  initializeApp({ projectId });
} else {
  const sa = JSON.parse(process.env.FIREBASE_SA || '{}');
  if (!sa.project_id) throw new Error('FIREBASE_SA secret is missing or not a service account key');
  projectId = sa.project_id;
  initializeApp({ credential: cert(sa), projectId });
}
const db = getFirestore();
const SITE = process.env.SITE_URL || `https://${projectId}.web.app`;
const TOPIC = (process.env.NTFY_TOPIC || '').trim();
const DAYS_BACK = 1, DAYS_AHEAD = 5;
const hash = (o) => createHash('sha1').update(JSON.stringify(o)).digest('hex').slice(0, 16);
const log = (...a) => console.log(...a);

// Defaults: bankroll 100,000 BB, no boost (odds match DraftKings exactly), new players start at 0.
const SEED_PUBLIC = { playC: 0, boost: 0, paused: false, maxWinC: 0, ntfy: TOPIC || 'thebook-' + randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '') };
const SEED_HOUSE = { bankC: 10000000, members: ['Josh', 'Sam'], dues: 0, duesStart: '' };

async function seed() {
  const [pub, house, bk] = await db.getAll(db.doc('config/public'), db.doc('config/house'), db.doc('config/bk'));
  const w = db.batch();
  let n = 0;
  if (!pub.exists) { w.set(pub.ref, SEED_PUBLIC); n++; }
  else {
    const up = {};
    if (TOPIC && pub.data().ntfy !== TOPIC) up.ntfy = TOPIC;
    if (pub.data().boost) up.boost = 0; // odds always match DraftKings exactly
    if (Object.keys(up).length) { w.update(pub.ref, up); n++; }
  }
  if (!house.exists) { w.set(house.ref, SEED_HOUSE); n++; }
  if (!bk.exists) { w.set(bk.ref, { exposureC: 0, netC: 0 }); n++; }
  if (n) { await w.commit(); log('seeded', n, 'settings docs'); }
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (email) {
    // Every sign-in account with the admin email gets the marker (duplicates can happen).
    try {
      let token, found = 0;
      do {
        const page = await getAuth().listUsers(1000, token);
        for (const u of page.users) {
          if ((u.email || '').trim().toLowerCase() !== email) continue;
          found++;
          const a = db.doc('admins/' + u.uid);
          if (!(await a.get()).exists) { await a.set({ email, at: Date.now() }); log('admin marker set for', email, u.uid); }
        }
        token = page.pageToken;
      } while (token);
      if (!found) log('admin account not created yet');
    } catch (e) {
      log('admin lookup failed:', e.code || e.message);
    }
  }
  return (pub.exists ? pub.data() : SEED_PUBLIC);
}
let topic = TOPIC;
async function ntfyTopic() {
  if (!topic) topic = ((await db.doc('config/public').get()).data() || {}).ntfy || '';
  return topic;
}

function etDate(offsetDays) {
  const now = new Date(Date.now() + offsetDays * 864e5);
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return p; // YYYY-MM-DD
}

// ESPN game summary (box score), for settling player props.
async function fetchSummary(lg, id) {
  const fx = process.env.ESPN_FIXTURE_DIR;
  if (fx) { const f = `${fx}/sum-${id}.json`; return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; }
  const r = await fetch(summaryUrl(LEAGUES[lg], id), { headers: { 'user-agent': 'thebook-sync' } });
  if (!r.ok) throw new Error(`ESPN summary ${lg} ${id}: HTTP ${r.status}`);
  return r.json();
}

// Player props for one game, as line sheet entries (prop_<pick>).
function propPx(lg, g) {
  const ev = st.PS && sgoMatch(st.PS.ev?.[lg], g);
  const px = {};
  if (!ev) return px;
  for (const [k, p] of Object.entries(ev.props)) {
    const r = ratioOf(p.odds);
    if (r) px['prop_' + k] = { line: p.line, odds: p.odds, r, n: p.n, s: p.s, o: p.o, sd: p.sd || '', bk: p.bk };
  }
  return px;
}

async function fetchBoard(lg, path, iso) {
  const ds = iso.replaceAll('-', '');
  const fx = process.env.ESPN_FIXTURE_DIR;
  if (fx) {
    const f = `${fx}/${lg}-${ds}.json`;
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { events: [] };
  }
  const r = await fetch(scoreboardUrl(path, ds), { headers: { 'user-agent': 'thebook-sync' } });
  if (!r.ok) throw new Error(`ESPN ${lg} ${ds}: HTTP ${r.status}`);
  return r.json();
}

async function ntfy(title, body, tags = 'football') {
  const t = await ntfyTopic();
  if (!t) return;
  try {
    await fetch('https://ntfy.sh/' + encodeURIComponent(t), {
      method: 'POST', body,
      headers: { Title: title, Tags: tags, Click: SITE + '/#hedge' },
    });
  } catch (e) { log('ntfy failed', e.message); }
}

// Shared state between passes. In loop mode promos, open bets and hedges come from live listeners
// (Firestore only charges a read when something changes) and the sync bookkeeping stays in memory.
const st = { H: null, ODDS: null, alert: 0, promos: null, open: null, hedged: null, lastMeta: 0, PS: null, manual: new Set() };
const LOOP_MIN = +process.env.LOOP_MINUTES || 0;   // 0 = one pass and exit
const FAST_DAYS = [0, 1];                           // refreshed every pass in loop mode
const FULL_EVERY = 10;                              // full window (yesterday to +5 days) every N passes

function listen() {
  db.collection('promos').onSnapshot((q) => { const m = {}; for (const d of q.docs) { const v = d.data(); if (v && v.f && v.on !== false) m[d.id] = v; } st.promos = m; }, (e) => log('promos listener', e.message));
  db.collection('bets').where('status', '==', 'Open').onSnapshot((q) => { st.open = q.docs; }, (e) => log('bets listener', e.message));
  db.collection('hedges').onSnapshot((q) => { st.hedged = new Set(q.docs.map((d) => d.id)); }, (e) => log('hedges listener', e.message));
}

async function pass(full) {
  if (!st.H) { const meta = (await db.doc('meta/sync').get()).data() || {}; st.H = meta.h || {}; st.ODDS = meta.odds || {}; st.alert = +meta.alert || 0; }
  const boost = 0;
  const H = st.H, ODDS = st.ODDS;
  // A partial pass keeps everything it did not re-fetch.
  const nextH = full ? {} : { ...H }, nextOdds = full ? {} : { ...ODDS };
  let promos = st.promos;
  if (!promos) { promos = {}; for (const d of (await db.collection('promos').get()).docs) { const v = d.data(); if (v && v.f && v.on !== false) promos[d.id] = v; } }

  // ---- player props (refreshed on their own, slower schedule) ----
  if (propsOn()) {
    try {
      if (!st.PS) st.PS = (await db.doc('meta/props').get()).data() || {};
      if (await refreshProps(st.PS)) await db.doc('meta/props').set(st.PS);
    } catch (e) { log('props failed:', e.message); }
  }

  // ---- games and line sheet ----
  const allGames = new Map();
  let w = db.batch(), ops = 0, writes = 0, errors = 0;
  const flush = async () => { if (ops) { await w.commit(); writes += ops; w = db.batch(); ops = 0; } };
  const put = async (ref, data) => { w.set(ref, data); ops++; if (ops >= 400) await flush(); };
  const del = async (ref) => { w.delete(ref); ops++; if (ops >= 400) await flush(); };
  const days = full ? Array.from({ length: DAYS_BACK + DAYS_AHEAD + 1 }, (_, i) => i - DAYS_BACK) : FAST_DAYS;

  for (const [lg, path] of Object.entries(LEAGUES)) {
    for (const d of days) {
      const iso = etDate(d);
      let data;
      try { data = await fetchBoard(lg, path, iso); } catch (e) { errors++; log('warn', e.message); continue; }
      const games = (data.events || []).map(parseGame);
      if (!games.length) continue;
      for (const g of games) {
        // Keep the last pre-game lines after kickoff.
        if (g.state === 'pre') {
          const o = {};
          for (const k of ODDK) if (g[k] != null) o[k] = g[k];
          if (Object.keys(o).length) nextOdds[g.id] = o;
        } else if (ODDS[g.id]) {
          for (const k of ODDK) if (ODDS[g.id][k] != null && g[k] == null) g[k] = ODDS[g.id][k];
          nextOdds[g.id] = ODDS[g.id];
        }
        g.lg = lg;
        allGames.set(g.id, g);
      }
      const key = `games/${lg}-${iso}`;
      const docData = { lg, date: iso, games: games.map(({ lg: _l, ...g }) => g) };
      const h = hash(docData);
      nextH[key] = h;
      if (H[key] !== h) await put(db.doc(key), docData);

      for (const g of games) {
        const lk = 'lines/' + g.id;
        const promo = promos[g.id] || null;
        const px = g.state === 'pre' ? { ...buildPx(g, boost, promo), ...propPx(lg, g) } : {};
        if (g.state === 'pre' && !Object.keys(px).length && !H[lk]) continue;
        const ln = {
          lg, state: g.state, start: Timestamp.fromDate(new Date(g.start)), startIso: g.start,
          away: g.away, home: g.home, px, promo: !!promo, book: g.book || '',
        };
        const lh = hash({ ...ln, start: g.start });
        nextH[lk] = lh;
        if (H[lk] !== lh) await put(db.doc(lk), ln);
      }
    }
  }
  // Remove old docs that dropped out of the window (full passes only).
  if (full) {
    for (const k of Object.keys(H)) {
      if (!(k in nextH)) {
        if (errors) { nextH[k] = H[k]; continue; } // keep if a fetch failed this run
        await del(db.doc(k));
      }
    }
  }
  await flush();

  // ---- settle open bets on finished games ----
  const open = st.open || (await db.collection('bets').where('status', '==', 'Open').get()).docs;
  let settled = 0;
  const boxes = new Map();
  for (const s of open) {
    const b0 = s.data();
    const g = b0.gameId && allGames.get(String(b0.gameId));
    if (!g || g.state !== 'post' || !g.done) continue;
    let box = null;
    if (b0.btype === 'prop') {
      if (st.manual.has(s.id)) continue;
      if (!boxes.has(g.id)) { try { const sm = await fetchSummary(g.lg, g.id); boxes.set(g.id, sm ? boxStats(sm) : null); } catch (e) { log('warn', e.message); boxes.set(g.id, null); } }
      box = boxes.get(g.id);
      if (!box || !Object.keys(box).length) continue; // box score not posted yet; try next pass
      if (!gradeProp(b0, box)) { st.manual.add(s.id); log(`prop bet ${s.id}: ${b0.prop?.n} not found in the ESPN box score, left for the owner to settle`); continue; }
    }
    try {
      await db.runTransaction(async (t) => {
        const snap = await t.get(s.ref);
        const b = snap.data();
        if (!b || b.status !== 'Open') return;
        const pr = b.btype === 'prop' ? gradeProp(b, box) : null;
        const r = b.btype === 'prop' ? pr && pr.r : grade(b, g);
        if (!r) return;
        const d = settleDelta(b, r);
        t.update(s.ref, { status: r, auto: true, result: pr ? propFinalText(b, pr) : finalText(g), settledAt: Date.now() });
        if (d.user) t.update(db.doc('users/' + b.uid), { heldC: FieldValue.increment(d.user.heldC), netC: FieldValue.increment(d.user.netC) });
        if (d.bk.exposureC || d.bk.netC) t.update(db.doc('config/bk'), { exposureC: FieldValue.increment(d.bk.exposureC), netC: FieldValue.increment(d.bk.netC) });
      });
      settled++;
    } catch (e) { log('settle failed', s.id, e.message); }
  }

  // ---- backup hedge alert ----
  const hedged = st.hedged || new Set((await db.collection('hedges').get()).docs.map((d) => d.id));
  const need = open.filter((s) => {
    const b = s.data(), g = allGames.get(String(b.gameId));
    return b.uid && b.b === BOOK && !hedged.has(s.id) && !(g && g.state === 'post');
  }).length;
  if (need > st.alert) await ntfy('THE BOOK', `${need} friend bet${need === 1 ? '' : 's'} need hedging. Open the Hedge desk.`, 'warning');

  // Save bookkeeping when something changed, and at least every 10 minutes (the daily check reads meta.at).
  const changed = writes || need !== st.alert || JSON.stringify(nextH) !== JSON.stringify(H);
  st.H = nextH; st.ODDS = nextOdds; st.alert = need;
  if (changed || full || Date.now() - st.lastMeta > 10 * 60e3) {
    const props = st.PS ? { every: st.PS.every || 0, used: st.PS.used || 0, at: st.PS.at || {}, err: st.PS.err || '' } : null;
    await db.doc('meta/sync').set({ h: nextH, odds: nextOdds, alert: need, at: Date.now(), errors, ...(props ? { props } : {}) });
    st.lastMeta = Date.now();
  }
  log(`${full ? 'full' : 'fast'} pass: ${allGames.size} games, ${writes} docs written, settled ${settled} of ${open.length} open bets${errors ? ', ' + errors + ' fetch warnings' : ''}`);
  return { games: allGames.size, errors };
}

async function main() {
  await seed();
  if (!LOOP_MIN) {
    const r = await pass(true);
    if (r.errors && !r.games) { console.error('ESPN fetch failed for every board'); process.exitCode = 1; }
    return;
  }
  // Loop mode: refresh today's and tomorrow's odds about every minute so prices follow DraftKings quickly.
  listen();
  const until = Date.now() + LOOP_MIN * 60e3;
  let n = 0, lastSeed = Date.now();
  while (Date.now() < until) {
    const t0 = Date.now();
    try { await pass(n % FULL_EVERY === 0); } catch (e) { log('pass failed:', e.message); }
    n++;
    if (Date.now() - lastSeed > 30 * 60e3) { try { await seed(); } catch (e) { log('seed failed:', e.message); } lastSeed = Date.now(); }
    const wait = Math.max(5e3, 60e3 - (Date.now() - t0));
    await new Promise((r) => setTimeout(r, wait));
  }
  log(`loop done after ${n} passes`);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
