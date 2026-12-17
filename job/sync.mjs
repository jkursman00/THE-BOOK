// THE BOOK scheduled job (GitHub Actions, every 5 minutes). Play credits only.
// 1. Seeds settings and the admin marker on first run.
// 2. Pulls ESPN scoreboards, writes games/{lg-date} and the bettable line sheet lines/{gameId}.
// 3. Settles open bets on finished games.
// 4. Sends a backup ntfy alert when friend bets are waiting to be hedged.
// Env: FIREBASE_SA (service account JSON), ADMIN_EMAIL, and optional NTFY_TOPIC and SITE_URL.
// Without NTFY_TOPIC a private random topic is created on first run and shown in GOD MODE.
// For the emulator: FIRESTORE_EMULATOR_HOST + GCLOUD_PROJECT, and ESPN_FIXTURE_DIR to use saved files.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { LEAGUES, ODDK, parseGame, buildPx, grade, scoreboardUrl, settleDelta, finalText, BOOK } from '../web/lib.js';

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

async function main() {
  const pub = await seed();
  const boost = 0;
  const metaRef = db.doc('meta/sync');
  const meta = (await metaRef.get()).data() || {};
  const H = meta.h || {}, ODDS = meta.odds || {};
  const nextH = {}, nextOdds = {};
  const promos = {};
  for (const d of (await db.collection('promos').get()).docs) {
    const v = d.data();
    if (v && v.f && v.on !== false) promos[d.id] = v;
  }

  // ---- games and line sheet ----
  const allGames = new Map();
  let w = db.batch(), ops = 0, writes = 0, errors = 0;
  const flush = async () => { if (ops) { await w.commit(); writes += ops; w = db.batch(); ops = 0; } };
  const put = async (ref, data) => { w.set(ref, data); ops++; if (ops >= 400) await flush(); };
  const del = async (ref) => { w.delete(ref); ops++; if (ops >= 400) await flush(); };

  for (const [lg, path] of Object.entries(LEAGUES)) {
    for (let d = -DAYS_BACK; d <= DAYS_AHEAD; d++) {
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
        const px = g.state === 'pre' ? buildPx(g, boost, promo) : {};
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
  // Remove old docs that dropped out of the window.
  for (const k of Object.keys(H)) {
    if (!(k in nextH)) {
      if (errors) { nextH[k] = H[k]; continue; } // keep if a fetch failed this run
      await del(db.doc(k));
    }
  }
  await flush();
  log(`games: ${allGames.size} in window, ${writes} docs written`);

  // ---- settle open bets on finished games ----
  const open = await db.collection('bets').where('status', '==', 'Open').get();
  let settled = 0;
  for (const s of open.docs) {
    const b0 = s.data();
    const g = b0.gameId && allGames.get(String(b0.gameId));
    if (!g || g.state !== 'post' || !g.done) continue;
    try {
      await db.runTransaction(async (t) => {
        const snap = await t.get(s.ref);
        const b = snap.data();
        if (!b || b.status !== 'Open') return;
        const r = grade(b, g);
        if (!r) return;
        const d = settleDelta(b, r);
        t.update(s.ref, { status: r, auto: true, result: finalText(g), settledAt: Date.now() });
        if (d.user) t.update(db.doc('users/' + b.uid), { heldC: FieldValue.increment(d.user.heldC), netC: FieldValue.increment(d.user.netC) });
        if (d.bk.exposureC || d.bk.netC) t.update(db.doc('config/bk'), { exposureC: FieldValue.increment(d.bk.exposureC), netC: FieldValue.increment(d.bk.netC) });
      });
      settled++;
    } catch (e) { log('settle failed', s.id, e.message); }
  }
  log(`settled ${settled} of ${open.size} open bets`);

  // ---- backup hedge alert ----
  const hedged = new Set((await db.collection('hedges').get()).docs.map((d) => d.id));
  const need = open.docs.filter((s) => {
    const b = s.data(), g = allGames.get(String(b.gameId));
    return b.uid && b.b === BOOK && !hedged.has(s.id) && !(g && g.state === 'post');
  }).length;
  const last = +meta.alert || 0;
  if (need > last) await ntfy('THE BOOK', `${need} friend bet${need === 1 ? '' : 's'} need hedging. Open the Hedge desk.`, 'warning');

  await metaRef.set({ h: nextH, odds: nextOdds, alert: need, at: Date.now(), errors });
  if (errors && !allGames.size) { console.error('ESPN fetch failed for every board'); process.exitCode = 1; }
}

main().catch((e) => { console.error(e); process.exit(1); });
