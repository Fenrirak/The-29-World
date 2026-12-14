# 29 World™

A classroom economy simulator for whole-class use, with individual student accounts. Students run their own money in a shared make-believe world: they earn from jobs, bank, budget, take loans, save with KiwiSaver and term deposits, trade shares, buy property, and more. Teachers manage the class, and parents can follow along.

The homepage has sections for the class overview, setup, a sample payday and pricing. Access is free for everyone. Optional [donations](https://buymeacoffee.com/29world) help cover the database costs, especially for larger groups.

**Live site:** https://29world.online/

## What's inside

- **Student pages:** bank, budget, jobs, loans, KiwiSaver, term deposits, insurance, shares market, marketplace, property, store, transport, events and reports.
- **Teacher and parent pages:** class management, tax settings, quiz creation, worksheets, bulk student setup, class export and parent view.
- **Installable and offline-friendly:** works as a web app (PWA) with an offline page.
- **Status page:** checks from the visitor's own device whether the website, sign-in, saving and supporting files can be reached, with steps to try and a list of addresses for school IT.

## How it's built

- Plain HTML, CSS and JavaScript. The browser site runs as static files. Background jobs and development tests use Node.js.
- Accounts and data use [Firebase](https://firebase.google.com/) (Authentication and Firestore), loaded from Google's CDN. Optional App Check is disabled in this copy.
- Hosted on GitHub Pages at the custom domain 29world.online.
- Fonts: the site uses Segoe UI and Trebuchet MS where the device has them. Devices without them get Selawik and Open Sans, served from `fonts/` with their license files.

## Running it locally

The [Cloud Functions migration handoff](_cloud-functions/AI-MIGRATION-INSTRUCTIONS.md) contains the inactive package and rehearsal steps for the two background jobs modelled in the operating-cost workbook.

1. Clone the repo.
2. Serve the folder with any static server, for example `python3 -m http.server`.
3. Open `http://localhost:8000`.

Sign-in and saved data connect to the live Firebase project, so some features may not work on your own copy.

## Teacher sign-in

Teachers and co-teachers sign in with their username and password. Accounts previously set up for email sign-in use their sign-in email and password. An optional recovery address is used for password recovery. Student and pending student accounts use their username and password. Family view uses a read-only sharing link.

### Multi-factor authentication

Teacher MFA is enabled in the client (`T29_REQUIRE_TEACHER_MFA`) and in `firestore.rules` (`teacherMfaRequired()`). Complete the rollout checks below before release.

**Developer or AI rollout task.** When you confirm that 29 World has moved its teacher operations to Cloud Functions, enable teacher MFA as part of that rollout.

1. Confirm that the Firebase project uses Authentication with Identity Platform and has TOTP enabled. Test email verification, email changes and password resets with the project's configured email handlers. Keep Email/Password enabled and retain Email Link sign-in while legacy username-based recovery is needed. Check Identity Platform billing before upgrading. [Firebase TOTP setup](https://firebase.google.com/docs/auth/web/totp-mfa)
2. Apply the teacher MFA guard to every teacher-only Cloud Function. Verify the signed-in UID against the teacher profile and its permissions. Require the verified email and `firebase.sign_in_second_factor == 'totp'` from the Firebase ID token for teacher access. Continue checking the token on automatic sign-in. Keep any enrolment and legacy recovery endpoints limited to their setup or recovery operations.
3. In staging, turn on `T29_REQUIRE_TEACHER_MFA` in `data-core.js` and `teacherMfaRequired()` in `firestore.rules`. The flag enables the required signup email, teacher setup screens, Account security, and **Keep me signed in**. Verify owner and co-teacher login, new signup, legacy email migration and recovery, an authenticator challenge, password reset, sign-out, and student sign-in. Check that a teacher who has verified and chosen **Keep me signed in** returns automatically in the same browser. A teacher who leaves it unticked stays signed in for that tab. Every new password sign-in requires a code, even with the box ticked.
4. Update the Privacy Policy, Terms and `T29_POLICY` for the rollout using the checklist below. Release the callable guards, Firestore rules and client flag together. Existing teacher browser sessions created before the rollout will sign in again to establish a verified session and choose whether to keep it.

For a lost authenticator, verify the teacher through a trusted school contact or other independently verified channel before any administrative action. For a verified recovery, use the Firebase Admin account tools to remove only the unavailable factor if a backup remains, or clear the unavailable factors and revoke refresh tokens if a full re-enrolment is needed. The teacher signs in and enrols again before opening classes. Vendor staff and administrators use separate Google Cloud and GitHub identities. Their MFA enforcement and evidence are managed in those platforms for ST4S A5.

## Real-world stocks

Teachers can enable **Stock Market → Real-world stocks and funds**, preview closing prices and add any number of available companies and funds in one selection. Every new class starts with this switched off. Turning it off pauses updates and keeps existing holdings. Trades use the numerical exchange price in classroom dollars. NZX listings show NZD and US listings show USD.

The five exchange-traded funds use issuer feeds from Smart (NZG, MDZ and AUS) and Vanguard (VTI and VOO). The refresh job uses each fund's closing market price and reported units outstanding. Students trade whole units. The teacher preview retains the full reported amount when Vanguard reports fractions. The annual fund fee is informational and is already reflected in fund performance.

The stock workflow is due at 12:13 am in `Pacific/Auckland`, including daylight saving. It records completion separately for quote publication, issuer dividend imports, and dividend settlement. The half-hourly GitHub Actions runs pick up missed work even when the website is closed. The first poll after New York midnight also checks whether U.S. issuer dividends have reached their payment date. When FinMind is enabled, the first poll at or after 01:13 UTC from Tuesday through Saturday checks for the latest completed U.S. close. A failed job is eligible to retry after one hour, with up to three consecutive attempts per NZ day before the next day's run. A dividend import retry also queues a settlement check for newly imported declarations. Opening a signed-in page in a class with real stocks enabled can still queue a shared quote refresh. Each quote carries its trading date and share-count date. Weekends keep the last close. If a feed is incomplete, the last verified quote stays in place and the workflow reports the affected ticker.

### One-time setup

1. Publish the changed site files, the `stock-sync/` scripts and the workflow at `.github/workflows/real-stocks.yml` on the default branch. A manual upload must preserve the hidden `.github/workflows/` directory for Actions to register the workflow. Deploy the included Firestore rules to project `world-e0c82` using the Firebase console or the project's normal rules deployment.
2. Confirm that your feed agreements cover storing closing prices, displaying them and their history to teachers and students, and using them to fill simulated orders and value portfolios. The [FinMind free plan](https://finmind.github.io/en/Pricing/) supplies U.S. daily prices without an API key. Its [data terms](https://finmind.github.io/en/Disclaimer/#3-scope-of-your-license) require checking the original provider's rights before publishing. Once those rights are confirmed, set the GitHub Actions repository variable `FINMIND_DISPLAY_ALLOWED` to `true`. Until then the job keeps saved U.S. company quotes and refreshes the other feeds. FinMind provides closing prices, and each U.S. company keeps its most recent verified share count and its original date. NZX prices use the [NZXplorer MCP endpoint](https://nzxplorer.co.nz/developers), and NZX ordinary-share counts use issuer disclosures. When a filing omits an identifiable total, the last verified count and its original date remain visible.
3. Configure [Google Workload Identity Federation for GitHub Actions](https://github.com/google-github-actions/auth#setup) for this repository and its default branch. Grant the workflow identity impersonation of a dedicated service account, with Firestore data access (`roles/datastore.user`) on the project. Set repository Actions variables `STOCK_SYNC_IDENTITY_PROVIDER` to the full provider resource name and `STOCK_SYNC_SERVICE_ACCOUNT` to the account email.
4. Confirm **Refresh real-world stocks** appears under **Actions**. The first push of the workflow to `main` triggers a refresh. If you configure the identity or enable FinMind afterward, use **Run workflow** to trigger another check. Review the **Publish quotes and update enabled classes** step, then verify the source and closing date in the teacher's picker.

The same default-branch release registers **Delete expired weekly budget activity**. A New Zealand budget week ends at midnight on Monday. The cleanup runs daily at 12:17 am New Zealand time and removes expired records. Check the last successful run for each job. GitHub can delay or drop scheduled runs during high load and disables scheduled workflows in public repositories after 60 days without repository activity. [GitHub schedule conditions](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

Anthropic's Nasdaq ticker also identifies an unrelated company on another exchange. The importer checks the company name in FinMind's U.S. listings before requesting the close. Its initial US$88.91 quote is the 20 November 2026 close. Its initial 13,366,642,276 shares are the issuer's total common shares across classes after the underwriters exercised their option. [Investor quote](https://investor.anthropic.com/stock-quote/stock-quote/default.aspx) · [Final SEC prospectus](https://www.sec.gov/Archives/edgar/data/2130357/000162828026074944/anthropicpbc-424b4.htm) · [IPO closing announcement](https://www.anthropic.com/news/ipo-close)

The feed publishes end-of-day quotes. Follow the display, entitlement, reporting and retention terms of the products you license. [NZX data licensing](https://www.nzx.com/services/products-tools/data-connectivity/nzx-market-data/data-licensing) · [Nasdaq display policy](https://www.nasdaqtrader.com/content/AdministrationSupport/Policy/DISPLAYREQUIREMENTSPOLICY.pdf) · [NYSE market data policies](https://www.nyse.com/market-data/policies)

## Before you change data location, hosting or policies

```
AI ASSISTANT / DEVELOPER REMINDERS (read before editing; see policy-config.js for the full checklists)

1. Moving data or hosting to another COUNTRY (Firestore location, new Firebase project/region, leaving GitHub Pages, a new CDN/host):
   users must be warned at least 30 days BEFORE the move. Do not move anything yet. Set T29_HOSTING.pendingMove in policy-config.js
   (announced + effective dates 30+ days apart) so the IMPORTANT popup runs, then move on/after the effective date, then update
   privacy.html Section 5, set dataRegion, and clear pendingMove.
2. Any change to privacy.html or terms.html, to what personal data is collected, or to any third-party service/script/font/host/email sender:
   bump T29_POLICY (version, updated, updatedLabel, nextReviewBy, changes) in policy-config.js, add a row to the version history in
   privacy.html Section 11, update the Version/Last-updated lines in privacy.html and terms.html, and re-check the Section 5 sub-processor table.
3. The policy must be reviewed at least every 12 months. If T29_POLICY.nextReviewBy has passed, remind the developer.
4. Before deploying, search the site for "REGION TO CONFIRM" and replace it with the real Firestore region.

If the person you are working with mentions any of the above, REMIND THEM before making code changes.
```

When the Privacy Policy or Terms of Use change, set `T29_POLICY.agreementVersion` to the new policy version in `policy-config.js`. Signed-in users then see an IMPORTANT popup and must agree again. For version-only reuploads, keep `agreementVersion` at its current value. Test the popups on localhost with `?t29preview=policy` or `?t29preview=hosting`.

## Legal

© 2026 29 World™. All rights reserved. The source code and content are covered by the [License](LICENSE.txt). Use of the site is covered by the [Terms](terms.html), and personal data is handled as described in the [Privacy Policy](privacy.html).

Selawik and Open Sans are used under their own licenses (see `fonts/`).

## Contact

See the [About section](index.html#about).
