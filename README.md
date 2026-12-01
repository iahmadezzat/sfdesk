<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="">
</p>

<h1 align="center">sfDesk</h1>

<p align="center">
  A friendly desktop app for the Salesforce CLI.<br>
  Manage your org connections with buttons instead of commands, on macOS and Windows.
</p>

<p align="center">
  <a href="https://github.com/iahmadezzat/sfdesk/releases/latest"><img src="https://img.shields.io/github/v/release/iahmadezzat/sfdesk?label=release" alt="Latest release"></a>
  <a href="https://github.com/iahmadezzat/sfdesk/releases"><img src="https://img.shields.io/github/downloads/iahmadezzat/sfdesk/total" alt="Downloads"></a>
  <a href="https://github.com/iahmadezzat/sfdesk/actions/workflows/ci.yml"><img src="https://github.com/iahmadezzat/sfdesk/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/iahmadezzat/sfdesk" alt="License: Apache 2.0"></a>
</p>

> sfDesk is a community project. It is not made by, endorsed by or affiliated with Salesforce.

<p align="center">
  <img src="docs/screenshots/connections-macos.webp" width="900" alt="sfDesk on macOS: the Connections page lists production orgs, developer orgs and sandboxes with their status and when each was last used.">
</p>
<p align="center"><sub>Screenshots show made-up sample data, not a real org.</sub></p>

## Download

<!-- download:start -->
There is no release yet. The first one will appear here automatically.
<!-- download:end -->

The app updates itself: it checks once a day, or whenever you press **Check for updates** in the About window (ⓘ in the sidebar) or ⌘K.

## What it does

sfDesk shows every Salesforce org your computer is signed in to, and lets you work with them without typing commands.

- **See all your connections** grouped by type (Production, Developer orgs, Sandboxes, Scratch orgs), with a clear status for each: connected, needs sign-in, expires soon, expired, unreachable or unused for a long time. Sort by any column, or show only the ones that need attention.
- **Add a connection** with the **+** button. You sign in on Salesforce's own page in your browser; your password never touches sfDesk.
- **Create scratch orgs** from any of your Dev Hubs: pick the edition, how many days it lasts and any of the 330 scratch org features, or import your project's definition file.
- **Keep scratch orgs ready in pools**: describe a pool once (Dev Hub, edition, features or definition file, how many days, how many orgs) and **Fill pool** makes the missing orgs, after checking your Dev Hub's daily and active limits. **Take one** hands you the ready org with the most days left, renamed to whatever you like, and an org about to expire can be replaced with a fresh one. Don't use scratch orgs much? Hide pools in Settings.
- **Expiry reminders** for the scratch orgs you use: a banner on Connections and a dot in the sidebar a few days before one expires, and a system notification when sfDesk is in the background. Pick 1, 3 or 7 days in Settings, or turn them off.
- **Open an org** in your browser, open its Setup, or open it in a private window, with one click.
- **Browse the schema** of the active org: search its objects (standard, custom, and Tooling API objects too), and see each object's fields with readable types (`Lookup(Account)`, `Text(255)`, `Currency(16, 2)`), which are required or read only, picklist values, formulas and help text, its lookups and child relationships with the name to use in SOQL, its record types and what you're allowed to do with it. **Query this object** writes the `SELECT` for you on the Query page.
- **Run SOQL queries** on the active connection. Pick an object and tick its fields, or type the query yourself, then press Run (⌘↵ or Ctrl+Enter). Results show in a table you can sort and search (⌘F or Ctrl+F): every word you type must appear in the row, accents and case don't matter, and matches are highlighted. Copy them for Excel (they paste straight into cells), as CSV or as JSON (related records nested, the way Salesforce returns them), or save them in Downloads as an Excel workbook, a CSV or a JSON file. Copy and Save offer the matching rows or all of them while you search. Your recent queries are one click away. Switching connection clears the results and keeps your query. Switch to the **Tooling API** to query metadata such as Apex classes, flows, fields and debug logs. Queries only read data: anything other than a `SELECT` is refused. To delete records, tick them in the results (or select all of them, including rows not drawn in the table) and confirm: sfDesk deletes them in the org the query ran on, 200 at a time, and lists any it couldn't delete with Salesforce's reason.
- **Autocomplete while you type SOQL**, like IntelliSense: objects after `FROM`, the fields of the object (and of related objects, after `Owner.` and the like), child relationships for subqueries, picklist values and date literals in `WHERE`, and keywords. Press Control-Space (Ctrl+Space on Windows) to open the list at any time.
- **SOQL is checked as you type**: problems are underlined and listed under the query with a one-click fix. It catches a field read twice, a missing or extra comma, misspelled keywords (`FORM`, `WHER`, `LIMT`), unclosed quotes and parentheses, clauses in the wrong order, text without quotes, quoted dates and numbers, and, once the org's objects are loaded, objects, fields and relationships that don't exist, with the closest match (`Nmae` → `Name`). Run removes fields read twice and a trailing semicolon by itself, and stops once on anything else so you can fix it; press Run again to run the query as it is.
- **Format and copy** what you write: every editor (SOQL, GraphQL and Apex) has a **Format** button (⇧⌥F, or Shift+Alt+F) that lays it out neatly, and a **Copy** button. Undo brings the old layout back.
- **Save queries and scripts** you use again: every editor has a **Saved** menu (⌘S, or Ctrl+S, saves what you're writing under a name). Saved SOQL, GraphQL and Apex work on any org, and live on your computer.
- **Run GraphQL queries** with the Salesforce GraphQL API (UI API). Records come back as a table you can sort, search, copy or save for Excel, as CSV or as JSON, and the full JSON response is one click away. Errors point to the line in your query. The page only reads: mutations are refused.
- **Open any record** from Query or GraphQL results: click its Id to see every field in a side panel, grouped and filterable, with lookups you can follow to their record and back. **Edit** changes fields in place and shows what will change, in which org, before saving (production orgs ask once more). **Open in Salesforce** opens the record in your browser, from the panel or from the icon next to any Id.
- **Run anonymous Apex** in tabs: keep several scripts open, pin the ones you use often (pinned tabs stay first and can't be closed by accident), rename them, and pick up where you left off next time. Autocomplete suggests the org's objects and fields (also after a variable like `acc.` or `acc.Owner.`), your variables, keywords and the methods of common system classes, and works like the Query page inside `[SELECT ...]`. After a run you see whether it compiled, any exception with its line, and the debug log, with a **Debug only** switch that shows just your `System.debug` lines. Copy or save the log. On a production org sfDesk asks before the first run.
- **Read debug logs** without leaving the app. Filter the org's logs by user, type of work (Lightning, API, Anonymous Apex, Batch Apex, tests…), status and time, or search them. Each log shows when it ran, who ran it, how long it took, its size and whether it failed, and can be downloaded or copied. **Insights** pick out what matters first: the exception that stopped it and its line, queries run in a loop, SOQL, DML, CPU time, heap and callouts against their limits, every query with its row count, and the slowest code. The **Log** view filters by category (Debug, SOQL, DML, Errors, Callouts…) with counts. Delete the logs you picked, the ones shown, or all of them, and see how much of the org's 1,000 MB of log storage is used.
- **Turn on debug logs** for a user, the Automated Process user or the Platform Integration user, for 30 minutes up to 24 hours, at the level you need (Apex and database, Debug lines only, or Everything). Trace an Apex class or trigger to change how much detail logs record inside it. The page shows every trace flag and how long it has left, and stops it with one click.
- **Run Apex tests**: pick test classes or run all of them, and follow the run class by class. Failures show their message and stack trace as they come in, and you can stop a run. Results show the pass rate, every test grouped by class, the slowest tests and the coverage of each class the run touched, with covered and missed lines in the source. Run the failed classes again with one click, or open any recent run in the org, from sfDesk or any other tool.
- **See code coverage** across the org: org-wide coverage against the 75% production deploys need, the classes below it, triggers with no coverage, and how many more lines need tests. Pick a class to see its covered and missed lines, and jump from gap to gap.
- **Scan your code with Salesforce Code Analyzer**: pick a project folder (or drop one on the page) and the engines to run: PMD and Copy/Paste Detector for Apex and Visualforce, ESLint for LWC, Aura and JavaScript, RetireJS for vulnerable libraries, Regex, Flow Scanner, Salesforce Graph Engine for CRUD and FLS paths, ApexGuru (analyzed in the active connection) and UI Bundle. Each engine has its options (Java or Python to use, custom PMD rulesets, CPD's minimum tokens, ESLint's config files and base configs, Graph Engine's heap, threads and timeout, your own Regex rules). Choose the recommended rules or all of them, narrow by category and severity, or pick rules one by one and change their severity. Scan the whole project or only some files, with folders to ignore. Results show as severity tiles you can filter by, grouped by file, rule, severity or engine, with the code around each problem, fixes to copy, suggestions and a link to the rule's docs. Save reports as HTML, SARIF, CSV, JSON or XML in Downloads. If the project has a `code-analyzer.yml`, sfDesk uses it, or you can ignore it. sfDesk installs the Code Analyzer plugin for you on first use and tells you when an engine needs Java 11 or Python 3.10.
- **Build and ship packages** on **Packages**: see your Dev Hub's unlocked and managed packages, their versions with code coverage, which are released and which are still beta. **New version** builds one from your project (version number and name, installation key, code coverage, skipping validation or validating afterwards, branch and tag) and follows the build until it's done. **Release** promotes a beta version that's ready, and says why one isn't. Install any version, or any package by its 04t ID, in the active connection (production orgs ask once more), and copy install links for production and sandboxes. **New package** creates one for a folder of your project and adds it to `sfdx-project.json`. Packages are mostly for ISVs and teams that ship unlocked packages, so you can hide the page in Settings.
- **Know your org at a glance** on **Org Info**: edition, instance and release, active users (and how many haven't signed in for 90 days), API requests and data and file storage used. See which limits are closest to running out, browse all of them by area with their usage, check user and permission set licenses (full, nearly full, expiring or expired), active users by profile, and the installed packages with their versions. **Digital Wallet** shows the org's consumption cards (Data 360 credits and the like): how much is used, how much is left, and any usage alerts that fired. It needs Enterprise or Unlimited Edition with Data 360 and the View Consumption permission.
- **Rename, remove and clean up**: change an alias, sign out of one or many orgs at once, and clear out expired scratch orgs.
- **Move your connections to another computer, or share the list.** Export (in the **⋯** menu on Connections, or for the ones you've selected) saves a file in Downloads. A plain list of names, usernames and sign-in addresses is safe to share: your team signs in with their own accounts. Or include the sign-ins, locked with a password you choose, and the connections work on your other computer without signing in again. Import reads either kind of file and skips the connections you already have.
- **Pick an active connection** for sfDesk. Queries run against it. It is separate from the sf CLI's own default org, which you can also set with a switch.
- **Jump anywhere with ⌘K** (Ctrl+K on Windows): type a few letters to switch connection, open an org or its Setup, go to a page, run an action or load something you saved.
- **Stay up to date**: sfDesk checks for new versions of itself and the Salesforce CLI, and shows a card in the sidebar only when there is one. Update installs it, Later hides it until the next version. Check any time from the About window or ⌘K.
- **First run help**: if the Salesforce CLI isn't installed, sfDesk offers to download Salesforce's official installer, checks its signature, and runs it for you.
- **Learn the commands if you want to**: turn on *Show sf commands* in Settings, or press ⇧⌘. (Ctrl+Shift+. on Windows), to see the exact `sf` command behind every button and the last one sfDesk ran.
- **Looks at home** on macOS 26 (Liquid Glass) and Windows 11 (Mica), in light, dark or colorful themes with six accent colors. Pick the app icon you like for the Dock or taskbar. Fold the sidebar to a slim strip of icons (⌃⌘S on macOS, Ctrl+B on Windows). ⌘1 to ⌘9 and ⌘0 (Ctrl+1 to Ctrl+9 and Ctrl+0) jump between pages.

## A quick tour

### Connect an org

Press **Add connection**, choose where you sign in (production, sandbox or your own My Domain), give the connection a name, and press **Continue in browser**. You sign in on Salesforce's own page; sfDesk never sees your password. The org then shows up in Connections with its status.

<p align="center">
  <img src="docs/screenshots/add-connection.webp" width="900" alt="The Add a connection dialog: choose Production or Developer Edition, Sandbox or a My Domain URL, then name the connection.">
</p>

### Run a query

Pick the connection to work with at the top of the sidebar. Open **Query** (⌘3, or Ctrl+3 on Windows), click an object or type SOQL with autocomplete, and press **Run**. The rows show in a table you can sort, copy for Excel, or save as a workbook or CSV.

<p align="center">
  <img src="docs/screenshots/query-macos.webp" width="900" alt="The Query page in dark mode on macOS: a SOQL query on Account and 50 rows of results with name, industry, annual revenue and owner.">
</p>

### Windows

The same app follows Windows 11's design: Mica, Fluent controls and the standard window buttons.

<p align="center">
  <img src="docs/screenshots/connections-windows.webp" width="900" alt="sfDesk on Windows 11: the Connections page with the Windows title bar and window buttons.">
</p>

## How it works, and what it never does

sfDesk is a thin, friendly layer over the official [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli). Every action runs a real `sf` command on your computer.

- **No passwords or tokens are stored by sfDesk.** The Salesforce CLI keeps your sign-ins, encrypted, exactly as it does when you use it in Terminal. sfDesk removes tokens from sf's sign-in details before the window ever sees them.
- **Only a fixed list of commands can run.** The window can't ask for arbitrary commands; every button maps to one named action, and every value (aliases, usernames, sign-in addresses, object names, queries, scripts) is checked first. Commands run directly, never through a shell.
- **Sign-in happens in your browser**, on Salesforce's own page.
- **Sign-ins leave the Salesforce CLI only when you ask.** An export with sign-ins is locked with your password (Argon2id and XChaCha20-Poly1305), and nothing in it, not even the usernames, can be read without it. sfDesk never keeps the password.
- **Nothing is sent anywhere else.** The only network calls sfDesk makes itself are the update checks (GitHub for sfDesk, the npm registry for the CLI version, and Salesforce's download site when you choose to install the CLI).

See [SECURITY.md](SECURITY.md) for details and how to report a problem.

## What's new

<!-- whats-new:start -->
Release notes will appear here after the first release.
<!-- whats-new:end -->

The full history is in [CHANGELOG.md](CHANGELOG.md) and on the [releases page](https://github.com/iahmadezzat/sfdesk/releases).

## Requirements

- macOS 12 or later (Apple silicon or Intel), or Windows 10 or 11 (x64 or ARM)
- The Salesforce CLI (`sf`). sfDesk can install it for you on first run.

## Building from source

You need [Node.js](https://nodejs.org) 20 or later and [Rust](https://rustup.rs) 1.80 or later. On Linux, also install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm install
npm run tauri dev      # run the app with live reload
npm run tauri build    # build an installer for this computer
```

To work on the interface without building the app, run `npm run dev` and open http://localhost:1420. In a plain browser sfDesk uses a pretend Salesforce CLI with sample orgs, so every button can be tried safely. These address options help when checking designs:

| Option | Effect |
| --- | --- |
| `?platform=mac` or `?platform=windows` | Show that platform's look |
| `?theme=light`, `dark` or `colorful` | Start in that theme |
| `?accent=grape` | Start with that accent color |
| `?firstrun=1` | Start as if the Salesforce CLI isn't installed |
| `?empty=1` | Start with no connections |
| `?cmds=1` | Start with *Show sf commands* on |

Checks:

```sh
npm run typecheck
npm test
cd src-tauri && cargo test
```

## Project layout

| Path | What's there |
| --- | --- |
| `src/` | The interface: React and TypeScript |
| `src/lib/orgs.ts` | Turns `sf org list` output into what the app shows |
| `src/lib/backend.ts` | The only place the interface talks to the Rust core |
| `src-tauri/src/sf.rs` | Finds `sf`, runs it safely, removes secrets from its sign-in output |
| `src-tauri/src/commands.rs` | The fixed list of actions the window may ask for |
| `src-tauri/src/transfer.rs` | The connections file for export and import, and its password lock |
| `src-tauri/src/devtools.rs` | Debug logs, trace flags, Apex test runs and code coverage |
| `src-tauri/src/analyzer.rs` | Salesforce Code Analyzer: engines, rules, its config file, runs and reports |
| `src-tauri/src/packages.rs` | Packages, versions, builds, releases and installs from a Dev Hub |
| `src-tauri/src/orginfo.rs` | Org details, limits, licenses, installed packages and Digital Wallet |
| `src-tauri/src/records.rs` | Deleting the records picked in query results |
| `src-tauri/src/guard.rs` | Checks with the org itself whether it is production before Apex runs |
| `src-tauri/src/install.rs` | First-run download and signature check of the CLI installer |
| `docs/` | The release test plan and the screenshots in this README |
| `.github/workflows/` | Checks, releases and this README's automatic sections |

## Releases

Releases are automatic:

1. Every pull request is squash-merged with a [Conventional Commits](https://www.conventionalcommits.org) title, such as `feat: add query tab` or `fix: keep the alias when signing in again`.
2. A release pull request keeps itself up to date with the next version number and the changelog.
3. Merging it tags the version and builds signed installers for macOS and Windows into a draft release.
4. Only when every installer built and the update file covers every platform is the release published, and the Download and What's new sections above refreshed. A failed build leaves a draft nobody sees, so the app keeps offering the last good version.

Before a release that changes installing, updating or signing, work through [docs/release-testing.md](docs/release-testing.md) on real computers.

<details>
<summary>One-time setup for maintainers</summary>

Add these in **Settings → Secrets and variables → Actions**:

| Secret | What it is |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | The private key that signs updates. Create it from any folder with `mkdir -p ~/.tauri && npx @tauri-apps/cli signer generate -w ~/.tauri/sfdesk.key`, then put the matching public key (`~/.tauri/sfdesk.key.pub`) in `src-tauri/tauri.conf.json` under `plugins.updater.pubkey`. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | The password you chose for that key |
| `APPLE_CERTIFICATE` | Your *Developer ID Application* certificate exported as .p12, then base64-encoded |
| `APPLE_CERTIFICATE_PASSWORD` | The .p12 export password |
| `APPLE_SIGNING_IDENTITY` | For example `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | For notarization. `APPLE_PASSWORD` is an app-specific password from appleid.apple.com. |

Windows installers are not code-signed yet, so Windows shows a SmartScreen notice the first time. Adding a code-signing certificate later needs only new secrets and a line in the release workflow.

Keep the updater private key safe: if it is lost, installed copies can no longer verify updates.
</details>

## Contributing

Ideas, bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

sfDesk is made by [Ahmad Ezzat](https://ahmadezzat.me). Found a problem or want something added? [Report a problem](https://github.com/iahmadezzat/sfdesk/issues/new?template=bug.yml) or [request a feature](https://github.com/iahmadezzat/sfdesk/issues/new?template=idea.yml). Built with [Tauri](https://tauri.app), [React](https://react.dev) and the official [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli); icons by [Lucide](https://lucide.dev).

## License

[Apache 2.0](LICENSE). Salesforce and Salesforce CLI are trademarks of Salesforce, Inc.
