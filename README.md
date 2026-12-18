# THE BOOK

A private sportsbook-style ledger for a group of friends. **Play credits only:** no real money is wagered, deposited or paid out, and nothing here connects to a real sportsbook.

Runs entirely on free tiers with no card on file:

| Piece | Service |
| --- | --- |
| Website, logins, database | Firebase (free Spark plan): Hosting, Authentication, Firestore |
| Bet checks and privacy | Firestore security rules (`firestore.rules`) |
| Line sheet and settlement, about every minute (nonstop runs that restart themselves) | GitHub Actions (`.github/workflows/sync.yml`, `job/sync.mjs`) |
| Live scores on screen | Each browser reads ESPN's public scoreboard directly |
| Player props (NFL, NBA), optional | SportsGameOdds free plan (`job/props.mjs`), settled from ESPN box scores |
| Phone alerts | ntfy (free app, no account) |
| Daily health check | GitHub Actions (`.github/workflows/health.yml`, `job/health.mjs`): alerts your phone only if something is broken |

## How it fits together

- `job/sync.mjs` pulls ESPN scoreboards, writes `games/{league-date}` and the bettable line sheet `lines/{gameId}` (DraftKings line plus the house boost, or a promo), settles open bets on final games, and sends a backup ntfy alert.
- With an `SGO_API_KEY` secret, `job/props.mjs` adds player props to the same line sheet (`prop_*` entries). The free plan allows about 2,500 games a month, so props refresh on a schedule that spreads what is left of the month evenly (every few hours). A paid plan speeds it up with no code change. `PROP_LEAGUES` (a repository variable, default `nba,nfl`; `ncaab` and `ncaaf` also work) picks the leagues. Prop bets settle from ESPN's final box score; a player who did not play is a push, and a player the job cannot find is left open for the owner to settle.
- Players place bets from the browser. `firestore.rules` accepts a bet only if the price matches the line sheet, the game has not started, the player has the credits, and the house can cover the payout. The stake hold and house exposure are updated in the same write.
- The owner account (marked in `admins/{uid}` by the job from the `ADMIN_EMAIL` variable) sees GOD MODE, the Hedge desk, every player, funds, dues and the support inbox.
- `web/` is the whole site. `web/lib.js` is shared with the job.

## Develop

```
npm install
npm test          # rules tests against the Firestore emulator (needs Java)
npm run emu       # local emulators; open http://127.0.0.1:5000
npm run build     # rebuild web/vendor/firebase.js
```

With the emulators running, `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 GCLOUD_PROJECT=demo-thebook node job/sync.mjs` runs the job locally.

First-time setup is in [SETUP.md](SETUP.md).
