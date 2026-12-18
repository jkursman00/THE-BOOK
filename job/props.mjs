// Player props from SportsGameOdds (https://sportsgameodds.com). Play credits only.
// The free plan allows a small number of games ("objects") a month, so each league is refreshed on a
// schedule that spreads what is left of this month's allowance evenly over the days that remain.
// A paid plan (or an "unlimited" one) needs no code change: the schedule speeds up on its own,
// down to PROPS_MIN_MINUTES. Leagues come from PROP_LEAGUES (default nba,nfl).
// Env: SGO_API_KEY (no key = no props), PROP_LEAGUES, PROPS_MIN_MINUTES, PROPS_WINDOW_HOURS, SGO_FIXTURE_DIR.
import { readFileSync, existsSync } from 'node:fs';
import { sgoProps, SGO_LEAGUE, PROP_STATS } from '../web/lib.js';

const KEY = (process.env.SGO_API_KEY || '').trim();
const FX = process.env.SGO_FIXTURE_DIR;
const API = 'https://api.sportsgameodds.com/v2';
export const PROP_LEAGUES = (process.env.PROP_LEAGUES || 'nba,nfl').split(',').map((s) => s.trim().toLowerCase()).filter((l) => SGO_LEAGUE[l] && PROP_STATS[l]);
const MIN_MIN = Math.max(5, +process.env.PROPS_MIN_MINUTES || 20);   // never refresh a league faster than this
const MAX_MIN = 12 * 60;                                                // and never leave it longer than this
const WINDOW_H = +process.env.PROPS_WINDOW_HOURS || 30;                 // only games starting within this many hours
const RESERVE = 150;                                                    // objects kept back each month for safety
const log = (...a) => console.log('[props]', ...a);

export const propsOn = () => !!(KEY || FX) && PROP_LEAGUES.length > 0;

async function get(path, q = {}) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries(q)) if (v != null) u.searchParams.set(k, String(v));
  const r = await fetch(u, { headers: { 'x-api-key': KEY, 'user-agent': 'thebook-sync' } });
  if (r.status === 401 || r.status === 403) throw new Error('SportsGameOdds key was not accepted (HTTP ' + r.status + ')');
  if (r.status === 429) throw new Error('SportsGameOdds limit reached (HTTP 429)');
  if (!r.ok) throw new Error('SportsGameOdds HTTP ' + r.status);
  return r.json();
}

// This month's allowance: { used, max } where max may be Infinity. Falls back to our own count.
async function usage(state) {
  if (FX) return { used: state.used || 0, max: 2500 };
  try {
    const d = (await get('/account/usage')).data || {};
    const m = d.rateLimits?.['per-month'] || {};
    const max = m['max-entities'] === 'unlimited' ? Infinity : +m['max-entities'] || 2500;
    return { used: +m['current-entities'] || 0, max };
  } catch (e) { log('usage check failed:', e.message); return { used: state.used || 0, max: 2500 }; }
}

async function fetchLeague(lg) {
  if (FX) {
    const f = `${FX}/sgo-${lg}.json`;
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).data || [] : [];
  }
  const now = new Date();
  const q = {
    leagueID: SGO_LEAGUE[lg], started: false, cancelled: false, oddsAvailable: true, limit: 50,
    startsAfter: now.toISOString(), startsBefore: new Date(+now + WINDOW_H * 3600e3).toISOString(),
  };
  const out = [];
  let cursor;
  do {
    const d = await get('/events/', { ...q, cursor });
    out.push(...(d.data || []));
    cursor = d.nextCursor;
  } while (cursor && out.length < 200);
  return out;
}

// state (kept in meta/props): { month, used, at:{lg:ms}, cost:{lg:n}, ev:{lg:[compact events]}, err }
// Returns true when the stored props changed.
export async function refreshProps(state) {
  if (!propsOn()) return false;
  const month = new Date().toISOString().slice(0, 7);
  if (state.month !== month) Object.assign(state, { month, used: 0 });
  state.at ??= {}; state.cost ??= {}; state.ev ??= {};
  // Drop leagues that were turned off and games that have started.
  let changed = false;
  for (const lg of Object.keys(state.ev)) if (!PROP_LEAGUES.includes(lg)) { delete state.ev[lg]; changed = true; }
  for (const lg of PROP_LEAGUES) {
    const keep = (state.ev[lg] || []).filter((e) => Date.parse(e.startsAt) > Date.now());
    if (keep.length !== (state.ev[lg] || []).length) { state.ev[lg] = keep; changed = true; }
  }
  // How often each league can refresh with what is left this month.
  const due = PROP_LEAGUES.filter((lg) => Date.now() - (state.at[lg] || 0) >= MIN_MIN * 60e3);
  if (!due.length) return changed;
  const { used, max } = await usage(state);
  const end = new Date(); end.setUTCMonth(end.getUTCMonth() + 1, 1); end.setUTCHours(0, 0, 0, 0);
  const daysLeft = Math.max(0.25, (end - Date.now()) / 864e5);
  const perDay = (max - used - RESERVE) / daysLeft;
  const costAll = PROP_LEAGUES.reduce((t, lg) => t + Math.max(1, state.cost[lg] ?? 8), 0);
  const every = perDay === Infinity ? MIN_MIN : perDay <= 0 ? Infinity : Math.min(MAX_MIN, Math.max(MIN_MIN, (24 * 60 * costAll) / perDay));
  state.every = every === Infinity ? 0 : Math.round(every);
  if (every === Infinity) { state.err = `Monthly SportsGameOdds allowance used (${used} of ${max}). Props pause until next month.`; log(state.err); return changed; }
  for (const lg of due) {
    if (Date.now() - (state.at[lg] || 0) < every * 60e3) continue;
    try {
      const raw = await fetchLeague(lg);
      state.at[lg] = Date.now();
      state.cost[lg] = raw.length;
      state.used = (state.used || 0) + raw.length;
      state.ev[lg] = raw.map((e) => sgoProps(e, lg)).filter((e) => Object.keys(e.props).length);
      state.err = '';
      changed = true;
      log(`${lg}: ${raw.length} games fetched, ${state.ev[lg].length} with props, next in about ${Math.round(every)} min (${used + raw.length} of ${max === Infinity ? 'unlimited' : max} used this month)`);
    } catch (e) {
      state.at[lg] = Date.now(); // wait a full interval before retrying
      state.err = e.message;
      log(lg, 'failed:', e.message);
    }
  }
  return changed;
}
