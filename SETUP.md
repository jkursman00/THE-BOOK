# Setting up THE BOOK (about 15 minutes, all free)

Nothing here asks for a card. If any screen asks you to upgrade or add billing, skip it: the free Spark plan is all THE BOOK needs.

## 1. Make this repository public

GitHub Actions is unlimited and free on public repositories. The code holds no data, names, passwords or keys.

GitHub → this repo → **Settings** → **General** → scroll to **Danger Zone** → **Change visibility** → **Make public**.

## 2. Create the Firebase project

1. Go to <https://console.firebase.google.com> and sign in with your Google account.
2. **Create a project**. Name it (for example `thebook`). Turn **off** Google Analytics. Finish.
3. Left menu **Build → Authentication** → **Get started** → **Email/Password** → turn on the first switch → **Save**.
4. Left menu **Build → Firestore Database** → **Create database** → pick a location near you (for example `nam5 (United States)`) → **Start in production mode** → **Create**.
5. Left menu **Build → Hosting** → **Get started** → click **Next** through every step (no commands needed) → **Continue to console**.
6. Gear icon → **Project settings** → **General** → under *Your apps* click the **`</>`** (Web) icon → nickname `THE BOOK` → **Register app** → **Continue to console**.

## 3. Create the deploy key

1. Gear icon → **Project settings** → **Service accounts** → **Generate new private key** → **Generate key**. A `.json` file downloads. Treat it like a password.
2. Still on that page, click **Manage service account permissions** (opens Google Cloud). In the list, find the account that starts with `firebase-adminsdk-`, click the pencil, **Add another role**, and add:
   - **Firebase Admin**
   - **Service Usage Consumer**

   Click **Save**.

## 4. Give the key to GitHub

GitHub → this repo → **Settings** → **Secrets and variables** → **Actions**:

1. **Secrets** tab → **New repository secret** → Name `FIREBASE_SA` → paste the whole contents of the `.json` file → **Add secret**. Then delete the downloaded file.
2. **Variables** tab → **New repository variable** → Name `ADMIN_EMAIL` → your email (the one you will sign in to THE BOOK with) → **Add variable**.

## 5. Deploy and sign in

1. GitHub → **Actions** → **Deploy site and database rules** → **Run workflow**. Wait for the green check (about 2 minutes).
2. Open `https://<your-project-id>.web.app` (the project ID is in Firebase **Project settings**). Create your account with the `ADMIN_EMAIL` address.
3. GitHub → **Actions** → **Sync games and settle bets** → **Run workflow**. This loads the games and marks your account as the owner. After that it runs by itself nonstop, refreshing odds about every minute.
4. Reload the site. You should see **GOD MODE**.

## 6. Turn on phone alerts

Install **ntfy** (App Store or Google Play). In GOD MODE, the **Phone alerts** card shows your private topic name. In ntfy tap **+**, enter that topic, and subscribe. Every new friend bet and support message pings your phone.

## 7. Invite friends

Send them the `web.app` link. They create an account with their email and get the starting credits set in House controls. On iPhone they can use Share → **Add to Home Screen** to get an app icon.

## 8. Player props (optional, free)

1. Sign up for the free plan at <https://sportsgameodds.com/pricing> and copy your API key.
2. GitHub → this repo → **Settings** → **Secrets and variables** → **Actions** → **Secrets** → **New repository secret** → Name `SGO_API_KEY` → paste the key → **Add secret**.
3. Props appear on NFL and NBA games (a **Player props** button on each game) within a few minutes of the next sync run. To change the leagues, add a repository **variable** `PROP_LEAGUES`, for example `nba,nfl,ncaab`.

The free plan covers about 2,500 games a month, so props refresh every few hours. Upgrading the plan makes them refresh faster on its own.
