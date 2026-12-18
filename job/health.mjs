// THE BOOK daily health check (GitHub Actions, once a day). Uses no Odds API credits.
// Checks the live site loads without errors, the data job is running and settling bets,
// and ESPN is reachable. Sends a phone alert (ntfy) only when something is wrong.
// Env: FIREBASE_SA, optional SITE_URL, NTFY_TOPIC, GITHUB_TOKEN + GITHUB_REPOSITORY, CHROME_PATH.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { LEAGUES, scoreboardUrl } from '../web/lib.js';

const emu = !!process.env.FIRESTORE_EMULATOR_HOST;
const sa = emu ? { project_id: process.env.GCLOUD_PROJECT || 'demo-thebook' } : JSON.parse(process.env.FIREBASE_SA || '{}');
if (!sa.project_id) throw new Error('FIREBASE_SA secret is missing');
initializeApp(emu ? { projectId: sa.project_id } : { credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();
const SITE = (process.env.SITE_URL || `https://${sa.project_id}.web.app`).replace(/\/$/, '');
const problems = [], notes = [];
const bad = (m) => { problems.push(m); console.log('PROBLEM:', m); };
const ok = (m) => { notes.push(m); console.log('ok:', m); };
const ago = (t) => Math.round((Date.now() - t) / 60e3);

async function checkSite() {
  for (const p of ['/', '/__/firebase/init.json', '/app.js', '/lib.js', '/style.css', '/vendor/firebase.js']) {
    try { const r = await fetch(SITE + p); if (!r.ok) bad(`Site file ${p} returned ${r.status}`); } catch (e) { bad(`Site unreachable (${p}): ${e.message}`); return; }
  }
  const exe = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/opt/pw-browsers/chromium'].find((x) => x && existsSync(x));
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  try {
    for (const [label, vp] of [['phone', { width: 390, height: 844 }], ['computer', { width: 1280, height: 900 }]]) {
      const page = await browser.newPage({ viewport: vp });
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' && !/favicon|fonts\.g/.test(m.text())) errs.push(m.text()); });
      await page.addInitScript(() => { try { localStorage.setItem('tb_intro', '1'); } catch (_) {} });
      await page.goto(SITE + '/', { waitUntil: 'load', timeout: 45000 });
      try { await page.waitForSelector('#authBox:not([hidden])', { timeout: 20000 }); } catch (_) { bad(`Sign-in page did not appear on a ${label}`); }
      // Footer link to the help center works when signed out.
      await page.click('footer a[data-go="h-contact"]');
      try { await page.waitForSelector('#h-contact', { state: 'visible', timeout: 8000 }); } catch (_) { bad(`Contact support link did not open on a ${label}`); }
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (wide > 2) bad(`Page is wider than the screen on a ${label} (${wide}px)`);
      if (errs.length) bad(`Errors in the page on a ${label}: ${[...new Set(errs)].slice(0, 3).join(' | ').slice(0, 300)}`);
      await page.close();
    }
    ok('site loads on phone and computer');
  } finally { await browser.close(); }
}

async function checkData() {
  const [meta, pub] = await Promise.all([db.doc('meta/sync').get(), db.doc('config/public').get()]);
  const m = meta.data() || {};
  if (!m.at) bad('The games job has never run');
  else if (ago(m.at) > 30) bad(`Games and odds have not refreshed for ${ago(m.at)} minutes (the odds job may be stuck)`);
  else ok(`games refreshed ${ago(m.at)} min ago`);
  if (m.errors) notes.push(`last run had ${m.errors} ESPN fetch warnings`);
  if (m.props?.err) notes.push(`player props: ${m.props.err}`);
  // Bets that should have settled: open, on a game that has been final for over an hour.
  const games = new Map();
  for (const d of (await db.collection('games').get()).docs) for (const g of d.data().games || []) games.set(String(g.id), g);
  const open = await db.collection('bets').where('status', '==', 'Open').get();
  const stuck = open.docs.filter((s) => { const g = games.get(String(s.data().gameId)); return g && g.state === 'post' && g.done && Date.now() - Date.parse(g.start) > 5 * 3600e3; });
  if (stuck.length) bad(`${stuck.length} bet${stuck.length === 1 ? '' : 's'} on finished games did not settle`);
  else ok(`${open.size} open bets, none stuck`);
  const pre = [...games.values()].filter((g) => g.state === 'pre' && Date.parse(g.start) > Date.now());
  const lines = await db.collection('lines').where('state', '==', 'pre').count().get();
  if (pre.length > 5 && !lines.data().count) bad(`${pre.length} upcoming games but no betting lines`);
  else ok(`${lines.data().count} games with lines`);
  // House books add up: exposure is never negative.
  const bk = (await db.doc('config/bk').get()).data() || {};
  if ((bk.exposureC || 0) < 0) bad('House "at risk" total is below zero');
  return (pub.data() || {}).ntfy || '';
}

async function checkEspn() {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const r = await fetch(scoreboardUrl(LEAGUES.nba, d)).catch(() => null);
  if (!r || !r.ok) bad('ESPN scores feed is not responding'); else ok('ESPN reachable');
}

async function checkActions() {
  const tok = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPOSITORY;
  if (!tok || !repo) return;
  for (const wf of ['sync.yml', 'deploy.yml']) {
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${wf}/runs?per_page=12&status=completed`, { headers: { authorization: 'Bearer ' + tok, accept: 'application/vnd.github+json' } });
    if (!r.ok) continue;
    const runs = (await r.json()).workflow_runs || [];
    const fails = runs.filter((x) => x.conclusion === 'failure').length;
    if (wf === 'sync.yml' && fails >= 2) bad(`The games job failed ${fails} of its last ${runs.length} runs`);
    if (wf === 'deploy.yml' && runs[0] && runs[0].conclusion === 'failure') bad('The last site update failed to deploy');
  }
}

const dbTopic = await checkData().catch((e) => { bad('Database check failed: ' + e.message); return ''; });
const topic = (process.env.NTFY_TOPIC || '').trim() || dbTopic;
await checkSite().catch((e) => bad('Site check crashed: ' + e.message));
await checkEspn();
await checkActions().catch(() => {});

if (problems.length) {
  const body = problems.map((p) => '• ' + p).join('\n');
  console.log('\n' + problems.length + ' problem(s) found');
  if (topic) {
    await fetch('https://ntfy.sh/' + encodeURIComponent(topic), {
      method: 'POST', body,
      headers: { Title: 'THE BOOK daily check: ' + problems.length + ' problem' + (problems.length === 1 ? '' : 's'), Tags: 'rotating_light', Priority: 'high', Click: `https://github.com/${process.env.GITHUB_REPOSITORY || ''}/actions` },
    }).catch(() => {});
  }
  process.exitCode = 1;
} else console.log('\nAll checks passed.');
// Open database connections would otherwise keep the process alive until the job times out.
process.exit(process.exitCode || 0);
