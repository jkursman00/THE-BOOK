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
  else return null; // player props are graded from the box score (gradeProp)
  return d > 0 ? 'Won' : d < 0 ? 'Lost' : 'Push';
}

export const fmtLine = (v) => (v > 0 ? '+' + v : String(v));
export function pickLabelOf(g, btype, pick, line, prop) {
  if (btype === 'prop' && prop) return `${prop.n} ${prop.o === 'over' ? 'Over' : 'Under'} ${line} ${propLabel(prop.s)}`;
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

/* ---------- player props ---------- */
// Leagues and stats offered as player props. s = short code stored on the bet; sgo = SportsGameOdds statID;
// espn = ESPN box score keys that add up to the stat. Adding a league here (and to PROP_LEAGUES) is all it takes.
export const PROP_STATS = {
  nba: [
    { s: 'pts', sgo: 'points', lab: 'Points', espn: ['points'] },
    { s: 'reb', sgo: 'rebounds', lab: 'Rebounds', espn: ['rebounds'] },
    { s: 'ast', sgo: 'assists', lab: 'Assists', espn: ['assists'] },
    { s: '3pm', sgo: 'threePointersMade', lab: 'Threes made', espn: ['threePointFieldGoalsMade'] },
    { s: 'pra', sgo: 'points+rebounds+assists', lab: 'Pts + Reb + Ast', espn: ['points', 'rebounds', 'assists'] },
  ],
  nfl: [
    { s: 'pyd', sgo: 'passing_yards', lab: 'Passing yards', espn: ['passingYards'] },
    { s: 'ptd', sgo: 'passing_touchdowns', lab: 'Passing TDs', espn: ['passingTouchdowns'] },
    { s: 'ryd', sgo: 'rushing_yards', lab: 'Rushing yards', espn: ['rushingYards'] },
    { s: 'cyd', sgo: 'receiving_yards', lab: 'Receiving yards', espn: ['receivingYards'] },
    { s: 'rec', sgo: 'receiving_receptions', lab: 'Receptions', espn: ['receptions'] },
  ],
};
PROP_STATS.ncaab = PROP_STATS.nba;
PROP_STATS.ncaaf = PROP_STATS.nfl;
export const SGO_LEAGUE = { nba: 'NBA', nfl: 'NFL', ncaab: 'NCAAB', ncaaf: 'NCAAF' };
const statOf = (s) => Object.values(PROP_STATS).flat().find((x) => x.s === s);
export const propLabel = (s) => statOf(s)?.lab || s;

// Player names from different feeds: lower case, no accents, punctuation or Jr./III suffixes.
export const normName = (n) => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z ]/g, ' ').replace(/\b(jr|sr|ii|iii|iv|v)\b/g, ' ').replace(/\s+/g, ' ').trim();
const sameTeam = (names, short, abbr) => {
  const s = normName(short), a = String(abbr || '').toLowerCase();
  return Object.values(names || {}).some((v) => { const n = normName(v); return !!n && (n === s || n.endsWith(' ' + s) || (a && n === a)); });
};
// The SportsGameOdds event for an ESPN game: same teams, starting within 3 hours.
export function sgoMatch(events, g) {
  const t = Date.parse(g.start) || 0;
  return (events || []).find((ev) => Math.abs((Date.parse(ev.startsAt) || 0) - t) < 3 * 3600e3
    && sameTeam(ev.home, g.home, g.ha) && sameTeam(ev.away, g.away, g.aa)) || null;
}

// SportsGameOdds event -> compact { eventID, startsAt, home:{names}, away:{names}, props:{pick:{line,odds,n,s,o,sd,bk}} }.
// Full-game over/under lines only: DraftKings when it has the prop, otherwise the market consensus.
export function sgoProps(ev, lg) {
  const stats = PROP_STATS[lg] || [], byId = Object.fromEntries(stats.map((x) => [x.sgo, x]));
  const out = { eventID: ev.eventID, startsAt: ev.status?.startsAt || '', home: ev.teams?.home?.names || {}, away: ev.teams?.away?.names || {}, props: {} };
  const homeId = ev.teams?.home?.teamID, odds = ev.odds || {}, players = ev.players || {};
  const price = (o) => {
    const dk = o?.byBookmaker?.draftkings;
    if (dk && dk.available !== false && dk.odds && dk.overUnder != null) return { odds: dk.odds, line: dk.overUnder, bk: 'DraftKings' };
    if (o && o.bookOddsAvailable && o.bookOdds && o.bookOverUnder != null) return { odds: o.bookOdds, line: o.bookOverUnder, bk: 'consensus' };
    return null;
  };
  for (const o of Object.values(odds)) {
    const st = byId[o.statID];
    if (!st || !o.playerID || o.periodID !== 'game' || o.betTypeID !== 'ou' || o.sideID !== 'over' || o.cancelled || o.ended || o.started) continue;
    const u = odds[o.opposingOddID || String(o.oddID || '').replace(/-over$/, '-under')];
    const po = price(o), pu = price(u);
    if (!po || !pu || po.bk !== pu.bk || Number(po.line) !== Number(pu.line)) continue;
    const line = Number(po.line), ro = ratioOf(po.odds), ru = ratioOf(pu.odds);
    if (!Number.isFinite(line) || !ro || !ru) continue;
    const pl = players[o.playerID] || {};
    const n = String(pl.name || [pl.firstName, pl.lastName].filter(Boolean).join(' ')).trim().slice(0, 40);
    if (!n) continue;
    const id = st.s + '_' + String(o.playerID).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40);
    const sd = pl.teamID ? (pl.teamID === homeId ? 'h' : 'a') : '';
    out.props[id + '_o'] = { line, odds: toAm(ro), n, s: st.s, o: 'over', sd, bk: po.bk };
    out.props[id + '_u'] = { line, odds: toAm(ru), n, s: st.s, o: 'under', sd, bk: pu.bk };
  }
  return out;
}

// When a key shows up in more than one box score group, the group that owns it wins.
const PRIMARY = { rushingYards: 'rushing', receivingYards: 'receiving', receptions: 'receiving', passingYards: 'passing', passingTouchdowns: 'passing' };
// ESPN game summary -> { normName: { name, dnp, v:{statKey:number} } } for every player in the box score.
export function boxStats(summary) {
  const out = {};
  for (const t of summary?.boxscore?.players || []) {
    for (const grp of t.statistics || []) {
      const keys = grp.keys || [];
      for (const a of grp.athletes || []) {
        const name = a.athlete?.displayName || '';
        if (!name) continue;
        const p = (out[normName(name)] ??= { name, dnp: true, v: {} });
        if (!a.didNotPlay) p.dnp = false;
        keys.forEach((k, i) => {
          // Combined columns like "3PT" = "4-9" (made-attempted); plain columns may be negative ("-2").
          const raw = String(a.stats?.[i] ?? ''), parts = String(k).split(/[-/]/);
          const vals = parts.length > 1 ? raw.split(/[-/]/) : [raw];
          parts.forEach((pk, j) => { const n = parseFloat(vals[j]); if (Number.isFinite(n) && !(pk in p.v && grp.name !== PRIMARY[pk])) p.v[pk] = n; });
        });
      }
    }
  }
  return out;
}
function findPlayer(box, name) {
  const k = normName(name);
  if (box[k]) return box[k];
  // Fallback: same last name and first initial, only if exactly one player fits.
  const [f, ...rest] = k.split(' '), last = rest.pop();
  if (!f || !last) return null;
  const hits = Object.entries(box).filter(([n]) => { const w = n.split(' '); return w[w.length - 1] === last && w[0][0] === f[0]; });
  return hits.length === 1 ? hits[0][1] : null;
}
// A player's final number for a prop, or null when the player can't be found (the owner settles it by hand).
// { dnp:true } when the player is listed but did not play: the bet is a push, as at the sportsbooks.
export function propValue(box, prop) {
  const st = statOf(prop?.s), p = st && findPlayer(box, prop.n);
  if (!p) return null;
  if (p.dnp) return { dnp: true, name: p.name };
  return { v: st.espn.reduce((t, k) => t + (p.v[k] || 0), 0), name: p.name };
}
export function gradeProp(b, box) {
  const pv = propValue(box, b.prop);
  if (!pv) return null;
  if (pv.dnp) return { r: 'Push', v: null, name: pv.name };
  const d = b.prop.o === 'over' ? pv.v - Number(b.line) : Number(b.line) - pv.v;
  return { r: d > 0 ? 'Won' : d < 0 ? 'Lost' : 'Push', v: pv.v, name: pv.name };
}
export const propFinalText = (b, pr) => (pr.v == null
  ? `${pr.name} did not play: push (ESPN). Auto-settled.`
  : `Final: ${pr.name} ${pr.v} ${propLabel(b.prop.s).toLowerCase()} (ESPN). Auto-settled.`);
