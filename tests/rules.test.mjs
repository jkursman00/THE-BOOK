// Security rules tests. Run with: npm test (starts the Firestore emulator).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, writeBatch, increment, serverTimestamp, Timestamp,
  collection, query, where, getDocs,
} from 'firebase/firestore';

let env;
const HOUR = 3600e3;
const future = new Date(Date.now() + 5 * HOUR);
const px = {
  spread_away: { line: 2.5, odds: '-117', r: 100 / 117 },
  spread_home: { line: -2.5, odds: '-103', r: 100 / 103 },
  ml_away: { line: 0, odds: '+150', r: 1.5 },
  prop_pyd_patrick_mahomes_1_nfl_o: { line: 262.5, odds: '-115', r: 100 / 115, n: 'Patrick Mahomes', s: 'pyd', o: 'over', sd: 'a', bk: 'DraftKings' },
  prop_pyd_patrick_mahomes_1_nfl_u: { line: 262.5, odds: '-105', r: 100 / 105, n: 'Patrick Mahomes', s: 'pyd', o: 'under', sd: 'a', bk: 'DraftKings' },
};

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-thebook',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'admins/josh'), { at: 1 });
    await setDoc(doc(db, 'config/public'), { playC: 1000000, boost: 0.5, paused: false, maxWinC: 0, ntfy: 'x' });
    await setDoc(doc(db, 'config/house'), { bankC: 10000000, members: ['Josh', 'Sam'] });
    await setDoc(doc(db, 'config/bk'), { exposureC: 0, netC: 0 });
    await setDoc(doc(db, 'lines/g1'), {
      lg: 'nfl', state: 'pre', start: Timestamp.fromDate(future), startIso: future.toISOString(),
      away: 'Chiefs', home: 'Bengals', px,
    });
    await setDoc(doc(db, 'users/sam'), { name: 'Sam', email: 's@x.com', startC: 1000000, adjC: 0, netC: 0, heldC: 0, at: 1 });
    await setDoc(doc(db, 'users/alex'), { name: 'Alex', email: 'a@x.com', startC: 1000000, adjC: 0, netC: 0, heldC: 0, at: 1 });
    await setDoc(doc(db, 'bets/alexbet'), { uid: 'alex', a: 'Alex', b: 'The Book', status: 'Open', riskC: 100, winC: 150 });
    await setDoc(doc(db, 'hedges/alexbet'), { skip: true });
  });
});

const as = (uid) => env.authenticatedContext(uid).firestore();

function betDoc(over = {}) {
  return {
    uid: 'sam', a: 'Sam', b: 'The Book', gameId: 'g1', lg: 'nfl', btype: 'ml', pick: 'away', line: 0, odds: '+150',
    riskC: 10000, winC: 15000, pickLabel: 'Chiefs to win', gameLabel: 'NFL: Chiefs at Bengals',
    terms: 'Sam takes Chiefs to win', start: future.toISOString(), status: 'Open', createdAt: serverTimestamp(),
    date: '2026-12-12', due: 'Final score, Dec 13', ...over,
  };
}
async function placeBet(db, id, bet, { held, exp } = {}) {
  const b = writeBatch(db);
  b.set(doc(db, 'bets/' + id), bet);
  b.update(doc(db, 'users/sam'), { heldC: increment(held ?? bet.riskC), lastBet: id });
  b.update(doc(db, 'config/bk'), { exposureC: increment(exp ?? bet.winC), lastBet: id });
  return b.commit();
}

test('player reads only their own data', async () => {
  const db = as('sam');
  await assertSucceeds(getDoc(doc(db, 'users/sam')));
  await assertFails(getDoc(doc(db, 'users/alex')));
  await assertFails(getDoc(doc(db, 'bets/alexbet')));
  await assertFails(getDocs(collection(db, 'bets')));
  await assertSucceeds(getDocs(query(collection(db, 'bets'), where('uid', '==', 'sam'))));
  await assertFails(getDoc(doc(db, 'config/house')));
  await assertFails(getDoc(doc(db, 'config/bk')));
  await assertFails(getDoc(doc(db, 'hedges/alexbet')));
  await assertFails(getDocs(collection(db, 'users')));
  await assertSucceeds(getDoc(doc(db, 'config/public')));
  await assertSucceeds(getDoc(doc(db, 'lines/g1')));
});

test('signed-out visitors read nothing', async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, 'config/public')));
  await assertFails(getDoc(doc(db, 'lines/g1')));
});

test('admin reads everything', async () => {
  const db = as('josh');
  await assertSucceeds(getDocs(collection(db, 'users')));
  await assertSucceeds(getDocs(collection(db, 'bets')));
  await assertSucceeds(getDoc(doc(db, 'config/house')));
  await assertSucceeds(getDoc(doc(db, 'hedges/alexbet')));
});

test('new account gets exactly the starting credits', async () => {
  const db = as('newbie');
  const base = { name: 'Newbie', email: 'n@x.com', adjC: 0, netC: 0, heldC: 0, at: serverTimestamp() };
  await assertFails(setDoc(doc(db, 'users/newbie'), { ...base, startC: 99999999 }));
  await assertFails(setDoc(doc(db, 'users/newbie'), { ...base, name: 'The Book', startC: 1000000 }));
  await assertFails(setDoc(doc(as('newbie'), 'users/other'), { ...base, startC: 1000000 }));
  await assertSucceeds(setDoc(doc(db, 'users/newbie'), { ...base, startC: 1000000 }));
});

test('player cannot change their own balance fields', async () => {
  const db = as('sam');
  await assertFails(updateDoc(doc(db, 'users/sam'), { startC: 9999999 }));
  await assertFails(updateDoc(doc(db, 'users/sam'), { adjC: 5 }));
  await assertFails(updateDoc(doc(db, 'users/sam'), { netC: 5 }));
  await assertFails(updateDoc(doc(db, 'users/sam'), { heldC: -5000, lastBet: 'alexbet' }));
  await assertSucceeds(updateDoc(doc(db, 'users/sam'), { name: 'Sammy' }));
});

test('valid bet at the book price is accepted', async () => {
  await assertSucceeds(placeBet(as('sam'), 'b1', betDoc()));
  let s;
  await env.withSecurityRulesDisabled(async (ctx) => { s = (await getDoc(doc(ctx.firestore(), 'users/sam'))).data(); });
  assert.equal(s.heldC, 10000);
});

test('spread bet at the boosted line is accepted', async () => {
  const bet = betDoc({ btype: 'spread', pick: 'away', line: 2.5, odds: '-117', winC: Math.round(10000 * 100 / 117), pickLabel: 'Chiefs +2.5' });
  await assertSucceeds(placeBet(as('sam'), 'b2', bet));
});

test('edited price, line or payout is rejected', async () => {
  const db = as('sam');
  await assertFails(placeBet(db, 'x1', betDoc({ odds: '+500', winC: 50000 })));
  await assertFails(placeBet(db, 'x2', betDoc({ winC: 20000 })));
  await assertFails(placeBet(db, 'x3', betDoc({ btype: 'spread', pick: 'away', line: 10.5, odds: '-117', winC: 8547 })));
  await assertFails(placeBet(db, 'x4', betDoc({ btype: 'total', pick: 'over', line: 40, odds: '-110', winC: 9091 })));
});

test('bet must hold the stake and update house exposure', async () => {
  const db = as('sam');
  await assertFails(placeBet(db, 'x5', betDoc(), { held: 0 }));
  await assertFails(placeBet(db, 'x6', betDoc(), { held: 1 }));
  await assertFails(placeBet(db, 'x7', betDoc(), { exp: 0 }));
  const lone = doc(db, 'bets/x8');
  await assertFails(setDoc(lone, betDoc()));
});

test('player cannot bet more credits than they have', async () => {
  await assertFails(placeBet(as('sam'), 'x9', betDoc({ riskC: 1000001, winC: 1500002 })));
  await assertSucceeds(placeBet(as('sam'), 'ok', betDoc({ riskC: 1000000, winC: 1500000 })));
});

test('betting for someone else or under another name is rejected', async () => {
  await assertFails(placeBet(as('sam'), 'x10', betDoc({ a: 'Josh' })));
  await assertFails(placeBet(as('sam'), 'x11', betDoc({ uid: 'alex' })));
});

test('started game, pause, max payout and bankroll are enforced', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'config/public'), { playC: 1000000, boost: 0.5, paused: true, maxWinC: 0 });
  });
  await assertFails(placeBet(as('sam'), 'p1', betDoc()));
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'config/public'), { playC: 1000000, boost: 0.5, paused: false, maxWinC: 10000 });
  });
  await assertFails(placeBet(as('sam'), 'p2', betDoc()));
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'config/public'), { playC: 1000000, boost: 0.5, paused: false, maxWinC: 0 });
    await setDoc(doc(ctx.firestore(), 'config/bk'), { exposureC: 9990000, netC: 0 });
  });
  await assertFails(placeBet(as('sam'), 'p3', betDoc()));
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'config/bk'), { exposureC: 0, netC: 0 });
    await updateDoc(doc(ctx.firestore(), 'lines/g1'), { state: 'in' });
  });
  await assertFails(placeBet(as('sam'), 'p4', betDoc()));
  const past = new Date(Date.now() - HOUR);
  await env.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), 'lines/g1'), { state: 'pre', start: Timestamp.fromDate(past), startIso: past.toISOString() });
  });
  await assertFails(placeBet(as('sam'), 'p5', betDoc({ start: past.toISOString() })));
});

async function cancel(db, id, bet, { held, exp } = {}) {
  const b = writeBatch(db);
  b.update(doc(db, 'bets/' + id), { status: 'Cancelled', cancelAt: serverTimestamp() });
  b.update(doc(db, 'users/sam'), { heldC: increment(-(held ?? bet.riskC)), lastBet: id });
  b.update(doc(db, 'config/bk'), { exposureC: increment(-(exp ?? bet.winC)), lastBet: id });
  return b.commit();
}

test('cancel before start returns the stake; only once', async () => {
  const db = as('sam');
  const bet = betDoc();
  await assertSucceeds(placeBet(db, 'c1', bet));
  await assertFails(cancel(db, 'c1', bet, { held: 20000 }));
  await assertSucceeds(cancel(db, 'c1', bet));
  await assertFails(cancel(db, 'c1', bet));
});

test('cancel after the game starts is rejected', async () => {
  const db = as('sam');
  const bet = betDoc();
  await assertSucceeds(placeBet(db, 'c2', bet));
  const past = new Date(Date.now() - HOUR);
  await env.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), 'lines/g1'), { start: Timestamp.fromDate(past) });
  });
  await assertFails(cancel(db, 'c2', bet));
});

test('player cannot settle their own bet or touch the line sheet', async () => {
  const db = as('sam');
  await assertSucceeds(placeBet(db, 's1', betDoc()));
  await assertFails(updateDoc(doc(db, 'bets/s1'), { status: 'Won' }));
  await assertFails(updateDoc(doc(db, 'lines/g1'), { 'px.ml_away.odds': '+900' }));
  await assertFails(setDoc(doc(db, 'promos/g1'), { f: { aml: '+900' } }));
  await assertFails(setDoc(doc(db, 'funds/f1'), { uid: 'sam', amtC: 100000 }));
  await assertFails(setDoc(doc(db, 'admins/sam'), { at: 1 }));
});

test('support messages: own only', async () => {
  const db = as('sam');
  await assertSucceeds(setDoc(doc(db, 'msgs/m1'), { uid: 'sam', name: 'Sam', text: 'hi', at: serverTimestamp(), done: false }));
  await assertFails(setDoc(doc(db, 'msgs/m2'), { uid: 'alex', name: 'Sam', text: 'hi', at: serverTimestamp(), done: false }));
  await assertSucceeds(getDoc(doc(db, 'msgs/m1')));
  await assertFails(getDoc(doc(as('alex'), 'msgs/m1')));
});

function propBet(over = {}) {
  return betDoc({
    btype: 'prop', pick: 'pyd_patrick_mahomes_1_nfl_o', line: 262.5, odds: '-115', riskC: 11500, winC: 10000,
    prop: { n: 'Patrick Mahomes', s: 'pyd', o: 'over' }, pickLabel: 'Patrick Mahomes Over 262.5 Passing yards',
    terms: 'Sam takes Patrick Mahomes Over 262.5 Passing yards', ...over,
  });
}

test('player prop at the line sheet price is accepted', async () => {
  await assertSucceeds(placeBet(as('sam'), 'p1', propBet()));
});

test('player prop must match the line sheet player, stat and side', async () => {
  const db = as('sam');
  await assertFails(placeBet(db, 'p2', propBet({ prop: { n: 'Travis Kelce', s: 'pyd', o: 'over' } })));
  await assertFails(placeBet(db, 'p3', propBet({ prop: { n: 'Patrick Mahomes', s: 'ryd', o: 'over' } })));
  await assertFails(placeBet(db, 'p4', propBet({ prop: { n: 'Patrick Mahomes', s: 'pyd', o: 'under' } })));
  await assertFails(placeBet(db, 'p5', propBet({ prop: { n: 'Patrick Mahomes', s: 'pyd', o: 'over', x: 1 } })));
  await assertFails(placeBet(db, 'p6', propBet({ prop: null })));
  await assertFails(placeBet(db, 'p7', propBet({ line: 250.5 })));
  await assertFails(placeBet(db, 'p8', propBet({ odds: '+100', winC: 11500 })));
  await assertFails(placeBet(db, 'p9', propBet({ pick: 'pyd_someone_else_o' })));
});

test('only prop bets may carry a prop', async () => {
  await assertFails(placeBet(as('sam'), 'p10', betDoc({ prop: { n: 'Patrick Mahomes', s: 'pyd', o: 'over' } })));
});
