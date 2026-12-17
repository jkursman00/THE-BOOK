// Shared logic for THE BOOK, used by the browser app and the scheduled job.
// Play credits only.

export const LG = { nfl: 'NFL', ncaaf: 'CFB', ncaab: 'CBB', nba: 'NBA', mlb: 'MLB' };
export const LEAGUES = {
  nfl: 'football/nfl',
  ncaaf: 'football/college-football',
  ncaab: 'basketball/mens-college-basketball',
  nba: 'basketball/nba',
  mlb: 'baseball/mlb',
};
export const BOOK = 'The Book';
export const ODDK = ['spread', 'ou', 'hml', 'aml', 'book', 'hso', 'aso', 'oo', 'uo'];
export const PROMOK = ['spread', 'ou', 'aso', 'hso', 'oo', 'uo', 'aml', 'hml'];

export const r2 = (n) => Math.round(n * 100) / 100;
export const toC = (n) => Math.round(Number(n) * 100);

export function ratioOf(o) {
  const v = parseFloat(String(o ?? '').replace('−', '-'));
  if (!v || Math.abs(v) < 100) return null;
  return v < 0 ? 100 / Math.abs(v) : v / 100;
}
export const toAm = (r) => (r >= 1 ? '+' + Math.round(r * 100) : '-' + Math.round(100 / r));

export function scoreboardUrl(path, date) {
  let u = `https://site.api.espn.com/apis/site/v2/sports/${path}/scoreboard?dates=${date}`;
  if (path.includes('college-football')) u += '&groups=80&limit=200';
  return u;
}
export const summaryUrl = (path, id) => `https://site.api.espn.com/apis/site/v2/sports/${path}/summary?event=${id}`;

// ESPN scoreboard event -> compact game
export function parseGame(e) {
  const c = e.competitions[0], st = e.status.type;
  const t = {};
  for (const x of c.competitors) t[x.homeAway] = x;
  const g = {
    id: String(e.id), start: e.date, state: st.state, detail: st.shortDetail || st.detail || '', done: !!st.completed,
    away: t.away.team.shortDisplayName || t.away.team.displayName, aa: t.away.team.abbreviation || '',
    home: t.home.team.shortDisplayName || t.home.team.displayName, ha: t.home.team.abbreviation || '',
    as: parseInt(t.away.score || 0, 10) || 0, hs: parseInt(t.home.score || 0, 10) || 0,
  };
  // team logos (ESPN CDN only)
  for (const [side, k] of [['away', 'al'], ['home', 'hl']]) {
    const u = t[side].team.logo || '';
    if (/^https:\/\/a\.espncdn\.com\//.test(u)) g[k] = u;
  }
  const o = (c.odds || [null])[0];
  if (o && st.state === 'pre') {
    if (o.spread != null) g.spread = o.spread;
    if (o.overUnder != null) g.ou = o.overUnder;
    const ml = o.moneyline || {};
    for (const [side, k] of [['home', 'hml'], ['away', 'aml']]) {
      const v = ml[side]?.close?.odds;
      if (v) g[k] = v;
    }
    g.book = o.provider?.name || '';
    const ps = o.pointSpread || {}, tt = o.total || {};
    for (const [src, side, k] of [[ps, 'home', 'hso'], [ps, 'away', 'aso'], [tt, 'over', 'oo'], [tt, 'under', 'uo']]) {
      const v = src[side]?.close?.odds;
      if (v) g[k] = v;
    }
    // first-posted lines, for the game helper
    for (const [src, side, k] of [[ps, 'home', 'osp'], [tt, 'over', 'oou']]) {
      const v = parseFloat(String(src[side]?.open?.line ?? '').replace(/^[ou]/, ''));
      if (Number.isFinite(v)) g[k] = v;
    }
  }
  // season records and neutral site, for the game helper
  const rec = {};
  for (const side of ['away', 'home']) {
    const rr = t[side].records || [];
    const x = rr.find((q) => q.type === 'total') || rr[0];
    if (x && x.summary) rec[side] = x.summary;
  }
  if (Object.keys(rec).length) g.rec = rec;
  if (c.neutralSite) g.neu = true;
  return g;
}

// Bettable prices for one game: exactly the DraftKings line, or the house promo. promo = {f:{...}} or null.
// Returns {key:{line,odds,r}}. The old customer boost is no longer applied (boost argument ignored).
export function buildPx(g, _boost, promo) {
  const f = promo && promo.f ? { ...g, ...promo.f } : g;
  const isPromo = !!(promo && promo.f);
  const bo = (o) => {
    const r = ratioOf(o);
    if (!r) return null;
    return toAm(r);
  };
  const px = {};
  const put = (k, line, raw) => {
    const odds = bo(raw);
    if (!odds) return;
    px[k] = { line: Number(line), odds, r: ratioOf(odds) };
  };
  if (f.spread != null && f.spread !== '') {
    const sp = Number(f.spread);
    put('spread_away', -sp, f.aso || '-110');
    put('spread_home', sp, f.hso || '-110');
  }
  if (f.ou != null && f.ou !== '') {
    put('total_over', Number(f.ou), f.oo || '-110');
    put('total_under', Number(f.ou), f.uo || '-110');
  }
  if (ratioOf(f.aml)) put('ml_away', 0, f.aml);
  if (ratioOf(f.hml)) put('ml_home', 0, f.hml);
  return px;
}

// Bet grading from a final (or live) score. Returns Won/Lost/Push for the bettor (side a).
export function grade(b, g) {
  if (!g) return null;
  const h = +g.hs || 0, a = +g.as || 0, L = +b.line || 0;
  let d;
  if (b.btype === 'ml') d = b.pick === 'home' ? h - a : a - h;
  else if (b.btype === 'spread') d = (b.pick === 'home' ? h - a : a - h) + L;
  else if (b.btype === 'total') d = b.pick === 'over' ? h + a - L : L - (h + a);
  else return null;
  return d > 0 ? 'Won' : d < 0 ? 'Lost' : 'Push';
}

export const fmtLine = (v) => (v > 0 ? '+' + v : String(v));
export function pickLabelOf(g, btype, pick, line) {
  const team = pick === 'home' ? g.home : g.away;
  if (btype === 'ml') return team + ' to win';
  if (btype === 'spread') return team + ' ' + (Number(line) === 0 ? 'PK' : fmtLine(Number(line)));
  return (pick === 'over' ? 'Over ' : 'Under ') + line;
}

// Money moves when a bet settles (all cents). r = Won/Lost/Push/Cancelled.
// user: change to the player account (bets with uid). bk: change to the house.
export function settleDelta(b, r) {
  const risk = +b.riskC || 0, win = +b.winC || 0;
  const d = { user: null, bk: { exposureC: 0, netC: 0 } };
  if (b.uid) d.user = { heldC: -risk, netC: r === 'Won' ? win : r === 'Lost' ? -risk : 0 };
  if (b.b === BOOK) {
    d.bk.exposureC = -win;
    d.bk.netC = r === 'Won' ? -win : r === 'Lost' ? risk : 0;
  } else if (b.a === BOOK) {
    d.bk.exposureC = -risk;
    d.bk.netC = r === 'Won' ? win : r === 'Lost' ? -risk : 0;
  }
  return d;
}
export const finalText = (g) => `Final: ${g.away} ${g.as}, ${g.home} ${g.hs} (ESPN). Auto-settled.`;
