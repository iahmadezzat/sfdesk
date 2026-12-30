<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="sfDesk app icon">
</p>

<h1 align="center">sfDesk</h1>

<p align="center">
  A free, open-source desktop app for the Salesforce CLI, on macOS and Windows.<br>
  Work with your orgs, data, Apex, logs, jobs, deployments, packages, sandboxes, users and backups using buttons instead of commands.
</p>

<p align="center">
  <a href="https://iahmadezzat.github.io/sfdesk/"><b>Website</b></a> ·
  <a href="#download"><b>Download</b></a> ·
  <a href="#faq"><b>FAQ</b></a> ·
  <a href="CHANGELOG.md"><b>Changelog</b></a>
</p>

<p align="center">
  <a href="https://github.com/iahmadezzat/sfdesk/releases/latest"><img src="https://img.shields.io/github/v/release/iahmadezzat/sfdesk?label=release" alt="Latest release"></a>
  <a href="https://github.com/iahmadezzat/sfdesk/releases"><img src="https://img.shields.io/github/downloads/iahmadezzat/sfdesk/total" alt="Downloads"></a>
  <a href="https://github.com/iahmadezzat/sfdesk/actions/workflows/ci.yml"><img src="https://github.com/iahmadezzat/sfdesk/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://codecov.io/gh/iahmadezzat/sfdesk"><img src="https://codecov.io/gh/iahmadezzat/sfdesk/graph/badge.svg" alt="Code coverage"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/iahmadezzat/sfdesk" alt="License: Apache 2.0"></a>
</p>

sfDesk is a GUI for the Salesforce CLI (`sf`, the tool that used to be called SFDX). It's for Salesforce admins, developers and release managers who would rather click than remember commands and flags. Sign in to your production orgs, sandboxes, scratch orgs and Developer Edition orgs once, then run SOQL queries, load CSV and Excel files, run anonymous Apex and Apex tests, read debug logs, keep an eye on scheduled and batch Apex jobs, compare and deploy metadata, scan code with Code Analyzer, build packages, create and refresh sandboxes, look after users and their permission sets, and back up an org's data, files and metadata on a schedule, without leaving the app.

> sfDesk is a community project. It is not made by, endorsed by or affiliated with Salesforce.

<p align="center">
  <img src="docs/screenshots/connections-macos.webp" width="900" alt="sfDesk on macOS: the Connections page lists production orgs, developer orgs and sandboxes with their status and when each was last used.">
</p>

https://github.com/user-attachments/assets/38d4e4f9-1e52-4e3f-93a6-b626cf09730b

<p align="center"><sub>The screenshots and the short tour show made-up sample data, not a real org.</sub></p>

## Download

<!-- download:start -->
**[sfDesk v1.5.2](https://github.com/iahmadezzat/sfdesk/releases/tag/v1.5.2)**, released 2026-12-28

| Your computer | Download |
| --- | --- |
| macOS, Apple silicon | [sfDesk_1.5.2_aarch64.dmg](https://github.com/iahmadezzat/sfdesk/releases/download/v1.5.2/sfDesk_1.5.2_aarch64.dmg) |
| macOS, Intel | [sfDesk_1.5.2_x64.dmg](https://github.com/iahmadezzat/sfdesk/releases/download/v1.5.2/sfDesk_1.5.2_x64.dmg) |
| Windows, x64 | [sfDesk_1.5.2_x64-setup.exe](https://github.com/iahmadezzat/sfdesk/releases/download/v1.5.2/sfDesk_1.5.2_x64-setup.exe) |
| Windows, x64 (MSI) | [sfDesk_1.5.2_x64_en-US.msi](https://github.com/iahmadezzat/sfdesk/releases/download/v1.5.2/sfDesk_1.5.2_x64_en-US.msi) |
| Windows, ARM | [sfDesk_1.5.2_arm64-setup.exe](https://github.com/iahmadezzat/sfdesk/releases/download/v1.5.2/sfDesk_1.5.2_arm64-setup.exe) |

Not sure which Mac you have? Apple menu → About This Mac: "Apple M…" means Apple silicon.
<!-- download:end -->

On Windows, the easiest way is the **[Microsoft Store](https://apps.microsoft.com/detail/9NH1W0H6HVBZ)**. Microsoft signs the Store copy, so Windows installs it without a SmartScreen notice, and the Store keeps it up to date. It's the same app for x64 and ARM.

<a href="https://apps.microsoft.com/detail/9NH1W0H6HVBZ"><img src="https://get.microsoft.com/images/en-us%20dark.svg" width="200" alt="Get it from Microsoft"></a>

On a Mac you can also install it with [Homebrew](https://brew.sh):

```sh
brew install --cask iahmadezzat/tap/sfdesk
```

The Mac app is signed and notarized, so it opens without a warning. The Windows installers above aren't code-signed yet, so the first time Windows may show a SmartScreen notice: choose **More info**, then **Run anyway**, or get sfDesk from the Microsoft Store instead. See the [code signing policy](#code-signing-policy).

The app updates itself: it checks once a day, or whenever you press **Check for updates** in the About window (ⓘ in the sidebar) or ⌘K. That includes copies installed with Homebrew, so `brew upgrade` leaves sfDesk alone. The Microsoft Store updates the Store copy itself.

The Store copy works like the others, with one difference: to update the Salesforce CLI or install Code Analyzer, it shows the command to run in a terminal and a Copy button, instead of running it. Windows keeps a Store app's own changes to AppData apart from the rest of the system, so a CLI update made from inside it would reach only sfDesk. The same goes for anything you install from its Terminal page, so use Windows Terminal for that. Your sign-ins aren't affected: they're shared with the terminal as usual.

## What it does

sfDesk shows every Salesforce org your computer is signed in to, and gives you a page for each everyday job. Most pages work on the **active connection** you pick at the top of the sidebar.

| Page | What you do there | Shortcut |
| --- | --- | --- |
| **Connections** | See, add and tidy up your orgs, and create scratch orgs | ⌘1 |
| **Schema** | Browse objects, fields, relationships and record types, or draw a diagram of how objects connect | ⌘2 |
| **Query** | Run SOQL, then sort, search, copy, save or delete the results | ⌘3 |
| **GraphQL** | Run read-only GraphQL queries | ⌘4 |
| **Import & Export** | Load CSV or Excel files into an object, export records, and copy records between production and its sandboxes | ⌘5 |
| **Anonymous Apex** | Run Apex scripts in tabs and read their debug log | ⌘6 |
| **Apex Tests** | Run tests, follow them live and check code coverage | ⌘7 |
| **Debug Logs** | Read and clean up logs, and turn logging on for a user | ⌘8 |
| **Jobs** | Watch batch, queueable, future and scheduled jobs, see why they failed, and abort them | ⌘9 |
| **Deploy & Retrieve** | Compare your project with the org, deploy or retrieve, and follow every deployment | ⌘0 |
| **Code Analyzer** | Scan a project with PMD, ESLint, RetireJS and more | |
| **Packages** | Build, release and install package versions | |
| **Sandboxes** | Create, clone, refresh and delete sandboxes, and follow each copy | |
| **Users** | Find a user, edit their fields, reset their password, freeze them, log in as them and manage their permission sets | |
| **Backup** | Back up an org's records, and if you like its files and metadata, to a folder, now or every day or week, and put deleted or changed records back from a backup | |
| **Terminal** | Type commands in your own shell, in tabs, starting in your project folder | |
| **Org Info** | Check security health, limits, storage, licenses and installed packages, or compare two orgs | |

Shortcuts are shown for macOS. On Windows, use Ctrl for ⌘, Alt for ⌥ and Enter for ↵. The page shortcuts follow the sidebar's order until you [pick your own](#make-the-shortcuts-yours) in Settings → Shortcuts.

### Connections

- **Every org in one list**, grouped into Production, Developer orgs, Sandboxes and Scratch orgs. Each shows whether it's connected, needs sign-in, expires soon, expired, can't be reached or hasn't been used in a while.
- **Group by org** to see each production org with its sandboxes and the scratch orgs it made as a Dev Hub. sfDesk matches them by My Domain, by username and by the production org's own list of sandboxes, and you can move a connection to another family in its details.
- **Just start typing** on the page to find a connection by its alias or username, with no need to click the search box first. Esc or the ✕ in the box clears the search.
- **Add a connection** with the **+** button. You sign in on Salesforce's own page in your browser, so your password never touches sfDesk.
- **Open an org**, its Setup or a private window with one click. Rename, sign out of several orgs at once, and clear out expired scratch orgs.
- **Copy a login link** to open an org in another browser or profile: it's in the right-click menu, in the connection's details and in ⌘K. The link signs in as you and works once, so make a new one each time and share it with care. (Versions of the Salesforce CLI from before one-time links make one that works until its session ends.)
- **Choose the active connection** for sfDesk's pages from the top of the sidebar: your three most recent connections come first, so ↵ goes back to the last one, or type a few letters to find another. Hover a connection there and press ↗, or press ⌘↵ (Ctrl+↵ on Windows), to open it in your browser without switching to it. Right-click one for the menu the active connection's card has, plus **Make active**. It's separate from the sf CLI's default org, which you can also set with a switch.
- **Open the active connection in your browser** with the ↗ button on its card, or with ⇧⌘O (Ctrl+Shift+O on Windows) from any page. Right-click its card, or its badge when the sidebar is folded, to open Setup or a private window, copy a login link or the username, or see its details. Right-click any connection on the Connections page for the same menu.
- **A project folder for each connection.** Set it in the connection's details, and Deploy & Retrieve, Code Analyzer and Packages open that folder whenever the connection is active.
- **Export and import.** A plain list of your connections is safe to share, since your team signs in with their own accounts. To move to another computer, include the sign-ins, locked with a password you choose.

### Scratch orgs

- **Create scratch orgs** from any Dev Hub: pick the edition, how many days it lasts and any of the 330 features, or use your project's definition file.
- **Delete a scratch org** you're done with, not only its connection: right-click it on the Connections page, open its details, or tick several to delete them together. Salesforce deletes the org through its Dev Hub, so the Dev Hub has to be one of your connections, and sfDesk asks first.
- **Pools keep scratch orgs ready.** Describe a pool once and **Fill pool** makes the missing orgs, within your Dev Hub's limits. **Take one** hands you the org with the most days left.
- **Expiry reminders** 1, 3 or 7 days before a scratch org expires: a banner, a dot in the sidebar, and a notification when sfDesk is in the background.

Don't use scratch orgs much? Hide pools in Settings → General.

### Data

- **Schema** lists standard, custom and Tooling API objects. Fields show readable types like `Lookup(Account)` and `Text(255)`, plus picklist values, formulas and help text. **Query this object** writes the `SELECT` for you.
- **Schema diagrams** draw the objects you tick as cards, with every lookup and master-detail as a line. Drag cards around, zoom, add an object's parents or children in one click, and save the picture as PNG or SVG, or copy it as Mermaid for a README or wiki.
- **Query** has autocomplete for objects, fields, relationships, picklist values and dates (⌃Space opens it). Mistakes are underlined as you type, with one-click fixes (`Nmae` → `Name`). Press ⌘↵ to run.
- **Results** sort and search (⌘F). Copy them for Excel, as CSV or as JSON, or save them to Downloads as a workbook, CSV or JSON file. Recent queries are one click away.
- **Reading is the default.** Anything other than `SELECT` is refused. To delete records, tick them in the results and confirm; sfDesk lists any Salesforce refused, with the reason.
- **Tooling API** queries metadata such as Apex classes, flows and debug logs.
- **GraphQL** (UI API) shows records in the same table, with the full JSON one click away. Mutations are refused.
- **Import** a CSV file or a sheet of an Excel workbook to insert, update, upsert or delete records with the Bulk API. sfDesk matches columns to fields by name, finds related records by an external ID (`Account.ERP_Id__c`), and checks every row first: rows with a bad date, number, email or picklist value are left out and can be saved to fix. It then follows the job and lists the rows Salesforce refused, with the reason.
- **Export** an object's records, or what a query selects, as CSV, Excel or JSON. The file goes to Downloads.
- **Copy between orgs** takes records from a production org to one of its sandboxes, back the other way, or from one sandbox to another, and keeps their relationships:
  - **Pick an object** and, if you like, a condition or only the newest few, then tick the related records to bring: an account's contacts, its opportunities, their products, and so on.
  - **A check comes first, only reading.** It shows how many records are new, how many are there already, which ones differ and in which fields, and which lookups would stay blank.
  - **Records already there aren't added twice.** sfDesk finds them by their Id (a sandbox keeps the Ids it was copied with), by a unique field or an external ID that only one record has, or because an earlier copy made them. They're updated only if you tick **Update**.
  - **Lookups point at the right record.** Parents go in first and records that point to each other are joined up at the end. A parent you didn't pick comes along when the other org doesn't have it, or its lookup stays blank if you prefer.
  - **Users, queues and record types are never copied**: records use the ones the other org has.
  - **Email addresses going to a sandbox get `.invalid` after them**, so mail to them can't arrive. You can turn that off. An address the record in the sandbox already has stays as it is. It covers email fields only: names, phone numbers and other personal data are copied as they are, and sfDesk doesn't change the sandbox's email deliverability, automation or integrations, which can still send.
  - A copy takes up to 50,000 records, and files and attachments aren't copied yet. Production asks first. Each copy saves a log in Downloads: a CSV per object with every record's Id in both orgs and what happened.
- **Open any record** by clicking its Id: every field in a side panel, with lookups you can follow. **Edit** shows exactly what will change, and in which org, before it saves.

### Apex and tests

- **Anonymous Apex in tabs.** Keep several scripts open, pin the ones you use often, and pick up where you left off. Autocomplete knows the org's objects and fields and your variables.
- **Run just the lines you select.** With part of a script selected, **Run** becomes **Run selection**. Errors and the debug log still point at the lines in the editor.
- **After a run** you see compile errors, any exception with its line, and the log. **Debug only** shows just your `System.debug` lines.
- **Apex tests** run class by class, with failures and stack traces as they come in. Results show the pass rate, the slowest tests and coverage. Rerun the failures with one click.
- **Code coverage** for the whole org, against the 75% production deploys need. See the classes below it, and the covered and missed lines of each.

Production orgs ask before the first Apex run and before saving a record edit.

### Debug logs

- **Find the log you need** by user, type of work, status and time, or search them all.
- **Insights** show what matters first: the exception that stopped the run, queries in a loop, limits used and the slowest code.
- **Turn logging on** for a user, the Automated Process user or the Platform Integration user, from 30 minutes to 24 hours. Trace one Apex class or trigger, and stop any trace with one click.
- **Clean up** the logs you picked or all of them, and see how much of the org's 1,000 MB of log storage is used.

### Jobs

- **Apex jobs** lists the batch, queueable and future jobs that are running, queued or waiting in the flex queue, then the ones that finished in the last 7 days. A batch job shows how many of its batches are done and how many had errors.
- **Scheduled jobs** lists scheduled Apex, reports, dashboard refreshes, scheduled flows and data exports, with the schedule in plain words ("Weekdays at 6:00 AM", plus the time zone when it isn't yours), when each runs next and who scheduled it.
- **See why a job failed**: Salesforce's error for the job, the class behind it one click away, and a shortcut to its debug logs.
- **Abort jobs** that are waiting or running, or unschedule scheduled jobs, one or many at a time. A job that finished in the meantime is left as it was, and if Salesforce refuses one, sfDesk says which and why. Production orgs ask first.
- **Auto refresh** checks again every 15 seconds while jobs run or wait. The list is also read again whenever you come back to the page, or to sfDesk from another app. The page also shows how much of the org's daily async Apex allowance is used.

### Deploy and retrieve

- **Pick what to move** from your project or straight from the org, type by type, or open a `package.xml` from the project. Copy or save what you picked as a `package.xml`.
- **Compare before anything changes.** sfDesk fetches the org's copy of what you picked and lists every file that is new, changed or only on one side, with a line-by-line diff. Nothing changes in the org or in your project.
- **Deploy or validate** with the tests you need: none, the ones you name, the relevant tests Salesforce picks (beta), local tests or all tests. Follow components and tests as they run, each in a ring with its count and errors, then see errors at their file and line, test failures and coverage warnings.
- **Retrieve** writes the org's versions into your project and lists what was created and what changed.
- **Edit an Apex class or trigger** from the project list, with completion for your org's objects and fields. Save writes the file; Save and deploy sends that file alone, with the same test choices. If the file changed on disk since you opened it, sfDesk asks before writing over it.
- **A file sf can't read** (say, a field translation outside its object's folder) stops every deploy and retrieve in a project. sfDesk names it, says what's wrong, and can add it to the project's `.forceignore`.
- **Deployment status** lists the org's recent deployments, from sfDesk, the CLI, change sets or any other tool, with who started each one, how long it took and what failed. The one running comes first, then the ones waiting their turn (Salesforce runs one at a time in an org), then the finished ones. It updates every 5 seconds while one runs or waits, and checks every 15 seconds otherwise and whenever you come back to it, so a deploy started from your IDE shows up by itself. Cancel one that's running, or quick deploy a validation that passed with tests in the last 10 days.

Production orgs ask before a deploy or quick deploy. Validating doesn't change anything, so it doesn't ask.

### Code Analyzer

- **Scan a project folder** with Salesforce Code Analyzer. Pick the engines: PMD, Copy/Paste Detector, ESLint, RetireJS, Regex, Flow Scanner, Graph Engine, ApexGuru and UI Bundle.
- **Tune it** with each engine's options, recommended or all rules, categories, severities, and folders to ignore. Your project's `code-analyzer.yml` is used if it has one.
- **Results** group by file, rule, severity or engine, with the code around each problem, fixes to copy and a link to the rule's docs.
- **Reports** save to Downloads as HTML, SARIF, CSV, JSON or XML.

sfDesk installs the Code Analyzer plugin on first use, and tells you when an engine needs Java or Python.

### Packages

- **See your Dev Hub's packages**, unlocked and managed, with every version's status and code coverage. Where there's no coverage number, hover to see why.
- **New version** builds one from your project. **Versions being built**, from sfDesk, the command line or CI, lead the list with the step Salesforce is on and how long recent builds took. sfDesk tells you when they're done.
- **Release** promotes a beta that's ready, or says why it isn't.
- **Install** any version, or any package by its 04t ID, in the active connection. Copy install links for production and sandboxes.
- **New package** creates one for a folder of your project and adds it to `sfdx-project.json`.

Packages are mostly for ISVs and teams that ship packages, so you can hide the page in Settings → General.

### Sandboxes

- **See a production org's sandboxes** with their type, when each was last copied and the connection that signs in to it, the same list as Setup. The page follows the active connection, or its production org when a sandbox is active, and says so when that production org isn't connected.
- **New sandbox** creates a Developer, Developer Pro, Partial Copy or Full sandbox, or clones one of your sandboxes. Pick a sandbox template from the org's list for a Partial Copy or Full sandbox, and add a description, an Apex class to run after each copy, field history and Chatter where Salesforce allows them.
- **Follow each copy** while Salesforce makes it, with its progress and how long it has taken so far, even from other pages. When a new sandbox is ready, sfDesk signs in to it and adds it to Connections, and tells you, with a system notification if you're in another app.
- **Refresh** from production or another sandbox, and choose whether the new copy goes live as soon as it's ready or waits for you to **Activate** it. sfDesk warns when the type's refresh interval hasn't passed yet.
- **Delete** a sandbox, and the connection that signed in to it. Refresh and delete ask you to type the sandbox's name first.

You need a production org with sandbox licenses, and the Manage Sandboxes permission.

### Users

- **Find anyone** by name, username or email, and show active, frozen, inactive or all users. Each tab shows how many users the org has of that kind. Each user has their profile, role, license and last login, with a badge when they're frozen, locked out, a partner or a system user.
- **Edit** opens every field of the user in the same panel Query uses for a record, ready to change: name, email, username, profile, role, manager, time zone, locale, active and the rest. You see each change before it's saved.
- **Open in Salesforce:** the button beside a user, their name or their ID opens their record in your browser, as it does beside an ID in Query. **Open in Setup**, in the **⋯** menu, opens their page in Setup.
- **Permission sets and groups:** see what someone has, assign several at once or remove one. If Salesforce refuses one, for example because their license doesn't allow it, sfDesk says which and why and still assigns the rest.
- **Reset password** sends Salesforce's reset email, as Setup does, and shows a temporary password once in case the email doesn't arrive. **Unlock** lets in someone locked out after too many wrong passwords.
- **Freeze** stops someone logging in without deactivating them. **Unfreeze** lets them back in.
- **Log in as** opens the org in your browser as that user, in a private window if you like. The org has to let admins log in as any user.
- **Logins** lists their last 20 login attempts, with the result, app, browser and IP address.

Every change asks first. On production, sfDesk checks with the org itself and says so before anything changes, as it does for Apex.

### Backup

- **Back up every record** of the active connection to a folder you choose. Each backup gets a folder of its own, with a CSV file for each object, exported with the Bulk API. sfDesk counts each object's records first, backs up everything that has some, and lets you leave out any object. Objects added to the org later are picked up by themselves.
- **Files are opt-in.** Turn them on to download attachments, documents and the latest version of every Salesforce File, with a list that says which record each belongs to. They're off unless you ask, since they can take hours and a lot of disk space.
- **Metadata too, if you like:** objects, fields, flows, Apex, layouts, profiles and the rest, retrieved with the Metadata API in a format you can deploy back.
- **Every day or every week** at a time you pick, while sfDesk is open (even in the background). A backup missed while it was closed runs when it opens, and a system notification says how it went.
- **Copy only what changed.** After a full backup, the next ones copy just the records created, changed or deleted since, which takes minutes instead of hours. A full backup is made again once a week.
- **Keep the newest 3, 7, 14, 30 or 90** backups, or all of them. Older ones are deleted after a backup finishes, but the newest full backup and everything after it always stay.
- **Zip each backup** into one `.zip` file if you like. Records shrink a lot zipped. History, comparing, copying only what changed and keeping the newest few all work the same with zipped backups.
- **History** lists the backups in the folder with their size, records and how long they took. Open one to see what it copied object by object, or how many records each object gained or lost since the full backup before it.
- **Follow a backup** from any page, and stop it when you like: what it copied so far stays. Objects Salesforce refuses, and files that wouldn't download, are listed with the reason.
- **Restore** from any backup in History. Pick the org (the one backed up, or a sandbox copied from it) and the objects, and sfDesk compares the backup with the org first, only reading: how many records were deleted since, how many are still in the Recycle Bin, and how many changed, field by field. Then tick what to do per object:
  - **Put back** deleted records: ones still in the Recycle Bin are undeleted with their Ids; the rest are inserted again, parents first, with lookups pointed at the new records and their attachments and files attached again. They keep their Created By and Created Date when your user may set audit fields (Setup › User Interface › “Set Audit Fields upon Record Creation”, plus that permission); otherwise they show you and the restore's date.
  - **Roll back** changed records to the backup's values, in every field that differs or only the fields you pick.

  A backup of changes is restored together with the full backup before it. Production asks first. Each restore writes a log next to the backup: a CSV per object with every record's old Id, new Id and what happened.

Backups only read from the org; only a restore you confirm writes to it. Each backup has a `backup.json` describing what it holds, so it explains itself later.

### Terminal

- **Your own shell**, for whatever has no button yet: zsh or the shell you use on macOS, PowerShell on Windows, with your own settings, aliases and history. Programs that take over the screen, such as `vim` or `top`, work too.
- **Starts in your project.** A new terminal opens in the active connection's project folder, or your home folder if it has none. **Open in** starts one in another project or any folder you choose.
- **Tabs.** Open as many as you need. They keep running while you're on another page, and closing one asks first if a command is still running. Quitting sfDesk closes them all.
- **Insert connection** types `--target-org` and the active connection's name for you. Without it, `sf` runs on its own default org, as in any terminal, whatever connection is active in sfDesk.
- **Shortcuts as you know them.** On macOS: ⌘T new terminal, ⌘W close, ⌃Tab or ⇧⌘] next, ⌘C and ⌘V. On Windows: Ctrl+Shift+T, Ctrl+Shift+W, Ctrl+Tab, and Ctrl+C copies when something is selected and stops the command when nothing is. There, Ctrl+R, Ctrl+K and Ctrl+B go to the shell while you type in it.
- **⌃\` opens it from any page** (Ctrl+\` on Windows, the key left of the 1), as in Visual Studio Code, and goes back to where you were when pressed again. To give it one of ⌘1 to ⌘0 as well, pick Terminal in Settings → Shortcuts.
- **A look of its own.** Settings → Terminal has 14 styles, from Dracula, Nord and Solarized to a green or amber screen, plus the font, text size and cursor. It can stay dark while the app is light. Until you pick one, it matches the app and your code colors.
- **Links** open with ⌘-click (Ctrl-click on Windows).

### Org Info

- **At a glance:** edition, instance and release, active users (and who hasn't signed in for 90 days), API requests and storage.
- **Health Check:** Salesforce's Security Health Check score and every setting it checks, plus what it leaves out: admins who haven't signed in for 90 days, who can change or see all data, idle users and unassigned licenses, limits over 80%, Apex coverage under 75%, code saved at API versions over three years old, Process Builder processes still running, and Apex jobs that failed this week.
- **Limits and licenses:** what's closest to running out, every limit by area, and licenses that are full or expiring.
- **Installed packages** and active users by profile.
- **Compare** sets another org next to the active one: what each is, org-wide and per-class Apex coverage, limits, licenses and installed packages, with what differs first. Handy before a deploy, or to check that a sandbox still matches production.
- **Digital Wallet** shows Data 360 credits and other consumption cards, with their alerts. It needs Enterprise or Unlimited Edition with Data 360 and the View Consumption permission.

### Everywhere

- **⌘K** switches connection, opens an org, goes to a page, runs an action or loads something you saved.
- **⌘1 to ⌘9 and ⌘0** (Ctrl on Windows) open the pages you choose in Settings → Shortcuts, from the number row or the number keypad. **⌃\`** (Ctrl+\`) opens the terminal and goes back.
- **⌘R** (Ctrl+R or F5 on Windows) refreshes the page you're on, as in a browser: it presses the page's refresh button, or the record panel's when that's open.
- **Code colors.** Every editor colors SOQL, Apex and GraphQL. Pick the colors in Settings → Appearance: sfDesk, Visual Studio Code, GitHub, One Light and One Dark, Xcode and Solarized follow light and dark mode; Dracula, Monokai, Nord and Tokyo Night stay dark.
- **Saved queries and scripts.** Every editor has a **Saved** menu (⌘S saves), plus **Format** (⇧⌥F) and **Copy**. Saved items work on any org and stay on your computer.
- **Editor shortcuts, as in IntelliJ.** ⌘/ comments the line or the selected lines in and out: `//` in Apex and SOQL, `#` in GraphQL. In Apex, ⌥⌘/ (Ctrl+Shift+/ on Windows) adds a `/* */` block comment. The keypad's / works for both. ⌘D duplicates the line, ⌥⇧↑ and ⌥⇧↓ move lines, Tab and ⇧Tab indent every selected line, and ⌘⌫ deletes the line on macOS. Salesforce doesn't allow comments in SOQL, so sfDesk takes them out before a query runs.
- **Updates** for sfDesk and the Salesforce CLI show as a card in the sidebar, only when there is one.
- **First run:** if the Salesforce CLI isn't installed, sfDesk downloads Salesforce's official installer, checks its signature and runs it.
- **See the commands if you want.** Turn on *Show sf commands* in Settings → Advanced (⇧⌘.) to see the `sf` command behind every button. The last one that ran stays at the bottom of the window, with a button to copy it and one to show all of it.
- **Looks at home** on macOS 26 (Liquid Glass) and Windows 11 (Mica), in light, dark or colorful themes with six accent colors and two app icons. Fold the sidebar to icons with ⌃⌘S (Ctrl+B on Windows).

## A quick tour

### Connect an org

Press **Add connection**, choose where you sign in (production, sandbox or your own My Domain), give the connection a name, and press **Continue in browser**. You sign in on Salesforce's own page; sfDesk never sees your password. The org then shows up in Connections with its status.

<p align="center">
  <img src="docs/screenshots/add-connection.webp" width="900" alt="The Add a connection dialog: choose Production or Developer Edition, Sandbox or a My Domain URL, then name the connection.">
</p>

### Look up an object

Open **Schema** (⌘2) and pick an object to see its fields with readable types, its relationships and record types. Expand a field for its picklist values, formula or help text, and press **Query this object** to start a query with it.

<p align="center">
  <img src="docs/screenshots/schema-macos.webp" width="900" alt="The Schema page on macOS: the Account object with its kind, key prefix and what you can do with it, above a list of 34 fields with their API names, types such as Text(80), Picklist and Lookup(User), and badges like Custom, Read only and Unique.">
</p>

### Draw how objects connect

Switch **Schema** to **Diagram** and tick objects in the list, or start from an object and the ones it links to. Each card shows the object's ID, name and lookups, and a line runs from each lookup to the object it points to: thin for a lookup, bold for master-detail, with the fork at the child's end. Drag to move around, pinch or ⌘-scroll to zoom, and drag cards where you like (**Tidy up** lays them out again). Select a card to open its details, query it or add the objects it links to. **Export** saves the diagram as PNG or SVG in Downloads, or copies it as a Mermaid diagram that GitHub, Confluence and Notion draw.

<p align="center">
  <img src="docs/screenshots/schema-diagram-macos.webp" width="900" alt="The Schema diagram on macOS: Account, Contact, Opportunity, Opportunity Line Item, Product, Invoice and Invoice Line as cards, each listing its ID, name and lookups, joined by lines from each lookup to the object it points to, with the two master-detail lines in blue.">
</p>

### Run a query

Pick the connection to work with at the top of the sidebar. Open **Query** (⌘3, or Ctrl+3 on Windows), click an object or type SOQL with autocomplete, and press **Run**. The rows show in a table you can sort, copy for Excel, or save as a workbook or CSV. The query is colored in the code colors you pick in Settings → Appearance.

<p align="center">
  <img src="docs/screenshots/query-macos.webp" width="900" alt="The Query page in dark mode on macOS: a colored SOQL query on Account and 50 rows of results with name, industry, annual revenue and owner.">
</p>

### Import a spreadsheet

Open **Import & Export** (⌘5), choose what to do and the object, and drop a CSV or Excel file on the window. sfDesk matches the columns to fields and checks every row before anything is sent, so you see which rows have a problem and why. Press the button to load the rest, and sfDesk follows the job until Salesforce is done.

<p align="center">
  <img src="docs/screenshots/import-macos.webp" width="900" alt="The Import tab on macOS: the columns of a Contacts file matched to Contact fields, accounts found by their ERP ID, and a check that leaves out 2 of 2,480 rows, one with a bad email and one with a bad date.">
</p>

### Copy records to a sandbox

Open **Import & Export** (⌘5) and choose **Copy between orgs**. Pick the two orgs, an object and the related records to bring. A condition or **Only the newest** keeps it small.

<p align="center">
  <img src="docs/screenshots/copy-orgs-setup-macos.webp" width="900" alt="The Copy between orgs tab on macOS: from acme-prod, a production org, to its sandbox acme-uat, with Account picked and a tree of related objects where Contact, Opportunity and its line items are ticked.">
</p>

Press **Check what would be copied**. Nothing changes yet: you see what is new, what is there already and what differs, object by object.

<p align="center">
  <img src="docs/screenshots/copy-orgs-macos.webp" width="900" alt="The Copy between orgs tab on macOS, from acme-prod to acme-uat: 479 new records, 1,513 already there, 51 that differ and every relationship kept, with accounts, contacts, opportunities, cases, invoices and products listed below, each with a tick box to add the new ones or update the others.">
</p>

Untick what you don't want and press **Copy…**. Afterwards you see what was added, updated and refused for each object, and the log has every record's ID in both orgs.

<p align="center">
  <img src="docs/screenshots/copy-orgs-done-macos.webp" width="900" alt="A finished copy on macOS: 478 records added and 16 updated in acme-uat, 1 case that failed, 12 lookups set once both records were in, and a table of what was added, updated and refused for each object.">
</p>

### Run Apex and read the log

Open **Anonymous Apex** (⌘6), write a script with autocomplete, and press **Run** (⌘↵). Select a few lines first to run only those. Compile errors and exceptions show with their line, and **Debug only** keeps just your `System.debug` lines. Keep several scripts in tabs and pin the ones you use often.

<p align="center">
  <img src="docs/screenshots/apex-macos.webp" width="900" alt="The Anonymous Apex page in dark mode on macOS: a five-line script that loops over accounts, a green banner saying it ran on acme-prod in 1.5 seconds, and the debug log filtered to its six debug lines with their time, line number and level.">
</p>

### Run tests

Open **Apex Tests** (⌘7), tick test classes or press **Run all tests**, and follow them class by class. The result shows the pass rate, the run's coverage and the org-wide coverage against the 75% production deploys need, with every failure and its stack trace. **Run failed classes again** reruns only what failed.

<p align="center">
  <img src="docs/screenshots/tests-macos.webp" width="900" alt="The Apex Tests page on macOS: 12 test classes with a pass or fail mark each, and a run where 2 of 38 tests failed, with a 95% pass rate, 78% run coverage and 78% org-wide coverage, above the two failures and their stack traces.">
</p>

### Find the log you need

Open **Debug Logs** (⌘8) to filter the org's logs by user, type, status and time. New logs show when you come back to the page, or to sfDesk from another app; **Auto refresh** also checks every 20 seconds while it's open. Pick one and **Insights** puts what matters first: the exception that stopped it, queries and DML, CPU time, heap and callouts. **Turn on logging** traces a user for as long as you choose.

<p align="center">
  <img src="docs/screenshots/logs-macos.webp" width="900" alt="The Debug Logs page on macOS: 64 logs, 7 errors and 229 MB of log storage used, a list of logs by user and time, and a failed Lightning page log open, with insights showing it stopped on a NullPointerException at line 44, plus its SOQL queries, DML statements, CPU time and heap.">
</p>

### Watch your jobs

Open **Jobs** (⌘9) to see what's running in the org right now: batch jobs with their progress, queueables and future calls, the flex queue, and what failed this week. Pick a job to see its error and open its class, or tick the ones you want to stop and press **Abort**.

<p align="center">
  <img src="docs/screenshots/jobs-macos.webp" width="900" alt="The Jobs page on macOS: 2 jobs running, 3 waiting, 3 failed in the last 7 days and 11 scheduled, above a list of batch, queueable and future jobs. The running batch job AccountRollupBatch is open, 46 of 120 batches done.">
</p>

**Scheduled jobs** lists everything set to run later, soonest first, with each schedule in plain words. Open one to see its cron expression, time zone and when it last ran.

<p align="center">
  <img src="docs/screenshots/jobs-scheduled-macos.webp" width="900" alt="The Scheduled jobs tab in dark mode on macOS: scheduled Apex, reports, dashboard refreshes and flows with their schedule in words and their next run. The Nightly cleanup job is open: every day at 2:00 AM, its cron expression and time zone, and its next and last run.">
</p>

### Deploy a change

Open **Deploy & Retrieve** (⌘0) and choose your project folder. Tick what to deploy, or open a `package.xml`, then press **Compare** to see each file the deploy changes, line by line. **Deploy…** can validate first and run just the tests you name, and sfDesk follows the deploy until Salesforce is done.

<p align="center">
  <img src="docs/screenshots/deploy-macos.webp" width="900" alt="The Deploy tab on macOS: seven picked components compared with a production org, with 3 changed files, 8 new to the org and 3 the same, and a line-by-line diff of PropertyController.cls with the org's version in red and the project's in green.">
</p>

**Deployment status** shows every recent deployment in the org, whoever started it: the one running first, then the queue, then the finished ones. Pick one to see its components and tests as they run, its errors and test failures, or quick deploy a validation that passed.

<p align="center">
  <img src="docs/screenshots/deploy-status-macos.webp" width="900" alt="The Deployment status tab in dark mode on macOS: a running change set deploy at the top, two deployments waiting to start below it, then the finished ones. The running deploy is open, with a green ring for its 10 of 10 components and a ring for its Apex tests at 16 of 46, with 1 failed in red.">
</p>

### Edit a class and deploy it

In the project list on **Deploy & Retrieve**, press the pencil next to an Apex class or trigger. The editor completes your org's objects and fields as you type. **Save** writes the file to your project, and **Save and deploy…** sends that class alone to the org, with the tests you choose.

<p align="center">
  <img src="docs/screenshots/apex-editor-macos.webp" width="900" alt="The Apex editor on the Deploy tab on macOS: PropertyController.cls open with colored code and line numbers, completion offering the Industry picklist field of Account, and Save and Save and deploy buttons.">
</p>

### Scan your code

Open **Code Analyzer**, choose your project folder and the engines to run, and press **Scan** (⌘↵). Problems are grouped by file and colored by severity, with the code around each one and how to fix it. Save a report for your team as HTML, SARIF or CSV.

<p align="center">
  <img src="docs/screenshots/code-analyzer-macos.webp" width="900" alt="The Code Analyzer page on macOS: a project with PMD, ESLint, RetireJS, Regex and Flow Scanner turned on, and 34 violations grouped by file under critical, high, moderate, low and info counts.">
</p>

### Build and ship packages

Open **Packages** to see your Dev Hub's packages and each version's status and coverage. **New version** builds one from your project, and versions being built show at the top of the list with their progress. **Release** promotes a version, and the **⋯** menu on a version installs it or copies its install link.

<p align="center">
  <img src="docs/screenshots/packages-macos.webp" width="900" alt="The Packages page in dark mode on macOS: three packages from a Dev Hub, and the versions of one of them. A new version is building at the top, on step 4 of 5, checking metadata; below it are versions with beta or released status, code coverage and build date.">
</p>

### Create and refresh sandboxes

Open **Sandboxes** to see your production org's sandboxes. **New sandbox** starts a copy, and copies under way show their progress at the top. When a new one is done, sfDesk signs in to it so it's ready in Connections. The **⋯** menu on a sandbox refreshes, clones or deletes it.

<p align="center">
  <img src="docs/screenshots/sandboxes-macos.webp" width="900" alt="The Sandboxes page on macOS: six sandboxes of a production org. A Developer sandbox is being created at 12% and a Developer Pro sandbox is refreshing at 46%, a refreshed sandbox waits to be activated, and three ready sandboxes show when they were copied, how long it took and their connection.">
</p>

### Look after users

Open **Users** and pick someone to see their permission sets, recent logins and details. The tabs above the list show how many users are active, frozen, inactive and in all. **Edit** opens all their fields to change, **Assign** adds permission sets or groups, the **×** on a row removes one, and the other buttons at the top reset their password, freeze them or log in as them.

<p align="center">
  <img src="docs/screenshots/users-macos.webp" width="900" alt="The Users page in dark mode on macOS: a list of users with their last login, one locked out and one frozen, and Maya Chen picked, with her profile, role, license and five permission sets, one of them a group, and buttons to edit her, log in as her, reset her password or freeze her. The tabs above the list show 18 active, 1 frozen, 1 inactive and 19 users in all.">
</p>

### Back up an org

Open **Backup**, choose a folder and press **Back up now**. sfDesk counts each object's records first, so you see what will be copied and can leave anything out. Turn on files or metadata if you want them, and pick **Every day** or **Every week** to keep it going. **History** shows every backup in the folder, and a backup's details compare it with the full one before it. To get records back, pick **Restore…** in a backup's menu, choose the org and objects, and press **Compare**: sfDesk shows what was deleted or changed since, and you tick what to put back or roll back.

<p align="center">
  <img src="docs/screenshots/backup-macos.webp" width="900" alt="The History tab of the Backup page on macOS: a week of daily 02:00 backups of a production org in one folder. Full backups of 2.3 million records, about 1.3 GB, alternate with backups of changes of about 23,000 records each; one finished with problems and one was stopped. Cards above show the last backup, the last full backup, the next one tomorrow at 02:00 and 3.62 GB in the folder.">
</p>

### Check an org's health

Open **Org Info** and choose **Health Check**. You get Salesforce's own score and the settings that fall short, with what sfDesk finds on top, worst first. Each finding lists the people, code or jobs behind it, and **Open in Setup** takes you to Salesforce's Health Check to fix settings.

<p align="center">
  <img src="docs/screenshots/health-macos.webp" width="900" alt="The Health Check tab of Org Info on macOS: a score of 64% (Poor), 3 high-risk and 4 medium-risk settings, and findings worst first, including two admins who haven't signed in for 90 days, listed with their username, permissions and last sign-in.">
</p>

### Compare two orgs

Open **Org Info**, choose **Compare** and pick the second org. sfDesk reads both and lists only what differs: the release each is on, classes whose coverage went up or down or that only one org has, limits with a different maximum, licenses and package versions. Turn on **Show what's the same** to see everything.

<p align="center">
  <img src="docs/screenshots/compare-macos.webp" width="900" alt="The Compare tab of Org Info on macOS: a production org next to its sandbox, with org-wide coverage of 78% against 82%, the 4 details that differ, such as release and instance, and Apex classes whose coverage changed or that only one org has.">
</p>

### Use the terminal

Open **Terminal** (⌃\`) and type. It's your own shell, already in the active connection's project folder, so `git`, `npm` and any `sf` command work as they do elsewhere. Press **Insert connection** to add `--target-org` with the active connection to the command you're typing, and **+** for another tab. The palette button changes its style, font and cursor.

<p align="center">
  <img src="docs/screenshots/terminal-macos.webp" width="900" alt="The Terminal page on macOS: a zsh prompt in the dreamhouse project folder, the table that sf org list prints, and a finished deploy to acme-uat with 42 components and 64 passing tests. Tabs above, with buttons to open a terminal in another folder and to insert the active connection.">
</p>

<p align="center">
  <img src="docs/screenshots/terminal-settings-macos.webp" width="900" alt="The Terminal tab of Settings on macOS: 14 styles as tiles with Dracula picked, light or dark, the font, text size and cursor, and a sample. Behind it, the terminal is dark while the rest of the app is light.">
</p>

### Make the shortcuts yours

⌘1 to ⌘9 and ⌘0 open the first ten pages in the sidebar. To change that, open **Settings** (⌘,), choose **Shortcuts** and pick a page for each key, or **No page** to leave one free. Picking a page that already has a shortcut swaps the two, and **Use the sidebar's order** puts everything back. The new keys show in the sidebar's tooltips and in ⌘K.

<p align="center">
  <img src="docs/screenshots/shortcuts-macos.webp" width="900" alt="The Shortcuts tab of Settings on macOS: a page picked for each of ⌘1 to ⌘9 and ⌘0, with Users on ⌘4 and Sandboxes on ⌘5, a button to use the sidebar's order again, and ⌃` for the terminal.">
</p>

### Delete a scratch org

**Remove connection** only signs you out on your computer, and the scratch org keeps counting against your Dev Hub's limit. **Delete scratch org** deletes the org itself. Right-click one in **Connections**, or tick several and press **Delete scratch orgs…**. sfDesk lists what goes and when each would have expired, and asks before it deletes anything.

<p align="center">
  <img src="docs/screenshots/delete-scratch-macos.webp" width="900" alt="The Connections page on macOS with a dialog that asks whether to delete two scratch orgs. It lists both with their username and expiry date, and warns that this can't be undone.">
</p>

### Windows

The same app follows Windows 11's design: Mica, Fluent controls and the standard window buttons.

<p align="center">
  <img src="docs/screenshots/connections-windows.webp" width="900" alt="sfDesk on Windows 11: the Connections page with the Windows title bar and window buttons.">
</p>

## How it works, and what it never does

sfDesk is a thin, friendly layer over the official [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli). Every action runs a real `sf` command on your computer.

- **No passwords or tokens are stored by sfDesk.** The Salesforce CLI keeps your sign-ins, encrypted, exactly as it does when you use it in Terminal. sfDesk removes tokens from sf's sign-in details before the window ever sees them.
- **Buttons run only a fixed list of commands.** Every button maps to one named action, and every value (aliases, usernames, sign-in addresses, object names, queries, scripts) is checked first. Commands run directly, never through a shell.
- **The Terminal page is the one exception.** It's your own shell and runs what you type, with your account's rights, like any other terminal app. Nothing opens one or types in it but you.
- **Sign-in happens in your browser**, on Salesforce's own page.
- **Sign-ins leave the Salesforce CLI only when you ask.** An export with sign-ins is locked with your password (Argon2id and XChaCha20-Poly1305), and nothing in it, not even the usernames, can be read without it. sfDesk never keeps the password.
- **Nothing is sent anywhere else.** The only network calls sfDesk makes itself are the update checks (GitHub for sfDesk, and Salesforce's download site for the CLI version, or the npm registry if you installed the CLI with npm or that site doesn't answer) and the CLI installer from Salesforce's download site when you choose to install the CLI.

See [SECURITY.md](SECURITY.md) for details and how to report a problem.

## FAQ

<!-- faq:start -->
### What is sfDesk?

A desktop app for the Salesforce CLI (`sf`). Each page runs real `sf` commands for you, so you can work with orgs, SOQL, data loads, Apex, debug logs, Apex jobs, deployments, Code Analyzer, packages, sandboxes, users and backups without typing them.

### Is sfDesk free?

Yes. It's free and open source under the Apache 2.0 license. There's no account to create and no paid version.

### Is it made by Salesforce?

No. sfDesk is a community project by [Ahmad Ezzat](https://ahmadezzat.me). It isn't made by, endorsed by or affiliated with Salesforce, and it runs Salesforce's official CLI to do its work.

### Do I need the Salesforce CLI?

Yes, sfDesk works on top of it. If it isn't installed, sfDesk offers to download Salesforce's official installer, checks its signature and runs it for you.

### Which orgs does it work with?

Any org the Salesforce CLI can sign in to: production orgs, sandboxes, scratch orgs, Developer Edition orgs, Trailhead playgrounds and Dev Hubs. If you already use `sf` or `sfdx` in a terminal, the orgs you're signed in to show up in sfDesk straight away.

### Does it work with my SFDX project?

Yes. Deploy & Retrieve, Code Analyzer and Packages work on a Salesforce DX project folder (the one with `sfdx-project.json`), and each connection can remember its own project folder.

### Is it safe to use with a production org?

sfDesk stores no passwords or tokens: the Salesforce CLI keeps your sign-ins, as it does in a terminal. Queries and backups only read, unless you tick records and confirm a delete. Production orgs ask before the first Apex run, before a record edit is saved, before a deploy, before a restore, before records are copied into them, and before aborting jobs or changing a user. Refreshing or deleting a sandbox asks you to type its name first. [SECURITY.md](SECURITY.md) has the details.

### Does it send my data anywhere?

No. Your data goes between your computer and Salesforce, through the CLI. The only other requests sfDesk makes are update checks (GitHub for sfDesk, and Salesforce's download site or the npm registry for the CLI) and, when you ask for it, downloading the CLI installer.

### How is it different from Workbench, Salesforce Inspector or the VS Code extensions?

Workbench and Salesforce Inspector work in a browser session for one org, and the Salesforce Extensions for VS Code live inside an editor. sfDesk is a desktop app on top of the Salesforce CLI: every org you're signed in to is in one list, and one window covers queries, data loads, Apex, logs, jobs, deployments, Code Analyzer, packages, sandboxes and users. It works next to any editor, or none.

### Can sfDesk back up my org?

Yes. The Backup page copies every record of an org to a folder on your computer as CSV files, with the Bulk API, and can add attachments and files and the org's metadata. It can run every day or week while sfDesk is open, copy only what changed since the last backup, and keep only the newest few. It restores too: it compares a backup with the org, then puts back deleted records (undeleting them, or inserting them again with their files and lookups) and rolls changed ones back to the backup's values, as you pick. The metadata folder deploys back with Deploy & Retrieve or `sf project deploy start --metadata-dir`.

### Does sfDesk have a terminal?

Yes. The Terminal page opens your own shell (zsh or whatever you use on macOS, PowerShell on Windows) in tabs, starting in the active connection's project folder. Use it for `git`, `npm` or `sf` commands sfDesk has no button for. `sf` uses its own default org there unless you name one, and **Insert connection** adds the active connection to your command.

### Can I copy data from production to a sandbox?

Yes, with **Copy between orgs** on the Import & Export page, and from a sandbox to production or to another sandbox too. Pick an object, a condition if you want one, and the related records to bring. sfDesk shows what is new, already there or different before it writes anything, then adds parents first and points every lookup at the right record, so relationships survive even though new records get new Ids. Copying again doesn't make duplicates. Both orgs have to be connected and belong to the same production org. Users, queues and record types aren't copied, and neither are files and attachments yet.

### Can I delete a scratch org from sfDesk?

Yes. Right-click it on the Connections page and choose **Delete scratch org…**, or tick several to delete them together. That deletes the org in its Dev Hub with `sf org delete scratch`, while **Remove connection** only signs you out on your computer. The Dev Hub has to be one of your connections.

### Can I change the keyboard shortcuts?

You can choose which page each of ⌘1 to ⌘9 and ⌘0 opens (Ctrl on Windows), in Settings → Shortcuts. They work from the number row and the number keypad. The other shortcuts are fixed.

### Is there a Linux version?

Not yet. The installers are for macOS 12 or later and Windows 10 and 11. You can build sfDesk from source on Linux, but it isn't tested there.

### Can I see the commands it runs?

Yes. Turn on *Show sf commands* in Settings → Advanced, and every button shows the `sf` command behind it. The last command that ran stays at the bottom of the window, ready to copy.

### How do I update it?

You don't have to. sfDesk checks for a new version once a day and shows a card in the sidebar when there is one, including copies installed with Homebrew.

### Why does Windows warn me when I install it?

The Windows installers on the releases page aren't code-signed yet, so the first time you open one, Microsoft Defender SmartScreen says "Windows protected your PC". Choose **More info**, then **Run anyway**. The notice means the file has no signature yet, not that anything was found in it. To skip it, install sfDesk from the [Microsoft Store](https://apps.microsoft.com/detail/9NH1W0H6HVBZ) instead: Microsoft signs the Store copy, so it installs without a warning. Download sfDesk only from the Microsoft Store, its [releases page](https://github.com/iahmadezzat/sfdesk/releases) or website. The Mac app is signed and notarized, so it opens without a warning.
<!-- faq:end -->

## What's new

<!-- whats-new:start -->
**v1.5.2**

#### Bug Fixes

* drop the unvirtualizedResources capability from the Store package ([#83](https://github.com/iahmadezzat/sfdesk/issues/83)) ([a5e3a73](https://github.com/iahmadezzat/sfdesk/commit/a5e3a73ccf1a816ee725a718783065a6fee531a7))
<!-- whats-new:end -->

The full history is in [CHANGELOG.md](CHANGELOG.md) and on the [releases page](https://github.com/iahmadezzat/sfdesk/releases).

## Requirements

- macOS 12 or later (Apple silicon or Intel), or Windows 10 or 11 (x64 or ARM)
- The Salesforce CLI (`sf`). sfDesk can install it for you on first run.

## Building from source

You need [Node.js](https://nodejs.org) 20.19 or 22.12 or later, and [Rust](https://rustup.rs) 1.92 or later. On Linux, also install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm install
npm run tauri dev      # run the app with live reload
npm run tauri build    # build an installer for this computer
```

To work on the interface without building the app, run `npm run dev` and open http://localhost:1420. In a plain browser sfDesk uses a pretend Salesforce CLI with sample orgs, so every button can be tried safely. These address options help when checking designs:

| Option | Effect |
| --- | --- |
| `?view=query` | Open that page (`connections`, `schema`, `query`, `graphql`, `data`, `apex`, `tests`, `logs`, `jobs`, `deploy`, `analyzer`, `packages`, `sandboxes`, `users`, `backup`, `terminal` or `org`) |
| `?platform=mac` or `?platform=windows` | Show that platform's look |
| `?theme=light`, `dark` or `colorful` | Start in that theme |
| `?accent=grape` | Start with that accent color |
| `?code=dracula` | Start with those code colors |
| `?firstrun=1` | Start as if the Salesforce CLI isn't installed |
| `?empty=1` | Start with no connections |
| `?cmds=1` | Start with *Show sf commands* on |
| `?group=org` | Start with Connections grouped by org (`type`, `org` or `none`) |
| `?rail=1` | Start with the sidebar folded to icons |
| `?checked=1` | Start with every connection's status already checked |
| `?sandboxes=stopped` | Add a sandbox copy that Salesforce stopped |
| `?templates=unlisted` | Salesforce won't list the org's sandbox templates, so New sandbox asks for a template ID |
| `?active=acme-full` | Start with that connection active, by alias or username |
| `?style=dracula` | Start with that terminal style |
| `?terminal=fail` | The Terminal page can't start a shell |
| `?port=signin` or `?port=app` | Browser sign-ins find port 1717 taken, by an earlier sign-in (which can be stopped) or by another app |

Checks:

```sh
npm run typecheck
npm test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

`npm run coverage` runs the interface tests and writes a coverage report to `coverage/` (open `coverage/lcov-report/index.html`). For the Rust core, install [cargo-llvm-cov](https://github.com/taiki-e/cargo-llvm-cov) and run `cargo llvm-cov --open` in `src-tauri`. CI sends both reports to [Codecov](https://codecov.io/gh/iahmadezzat/sfdesk).

## Project layout

| Path | What's there |
| --- | --- |
| `src/` | The interface: React and TypeScript |
| `src/lib/orgs.ts` | Turns `sf org list` output into what the app shows |
| `src/lib/soql-complete.ts`, `soql-lint.ts` | SOQL autocomplete, and the checks that underline mistakes as you type |
| `src/lib/highlight.ts`, `code-themes.ts` | Code colors for Apex, SOQL and GraphQL, and the color themes |
| `src/components/Terminal.tsx`, `src/lib/terminal.ts` | The Terminal page, and which keys go to the shell |
| `src/components/TerminalSettings.tsx`, `src/lib/terminal-styles.ts` | Settings → Terminal, and the terminal's styles |
| `src/lib/backend.ts` | The only place the interface talks to the Rust core |
| `src-tauri/src/sf.rs` | Finds `sf`, runs it safely, removes secrets from its sign-in output |
| `src-tauri/src/commands.rs` | The fixed list of actions the window may ask for |
| `src-tauri/src/terminal.rs` | The Terminal page's shells: starting them, passing text both ways and closing them |
| `src-tauri/src/pools.rs` | Scratch org pools: filling them and handing out orgs |
| `src-tauri/src/transfer.rs` | The connections file for export and import, and its password lock |
| `src-tauri/src/devtools.rs` | Debug logs, trace flags, Apex test runs and code coverage |
| `src-tauri/src/jobs.rs` | Apex jobs and scheduled jobs, and aborting them |
| `src-tauri/src/analyzer.rs` | Salesforce Code Analyzer: engines, rules, its config file, runs and reports |
| `src-tauri/src/deploy.rs` | Deploy and retrieve: metadata types, `package.xml`, comparing with the org, deploys and their status |
| `src/lib/diff.ts` | The line-by-line diff shown when comparing files |
| `src/lib/orgcompare.ts` | Matches two orgs' details, coverage, limits, licenses and packages for Compare |
| `src-tauri/src/packages.rs` | Packages, versions, builds, releases and installs from a Dev Hub |
| `src-tauri/src/sandboxes.rs` | A production org's sandboxes and their copies: creating, cloning, refreshing, activating, signing in and deleting |
| `src-tauri/src/users.rs` | Users: finding and counting them, permission set assignments, freezing, password resets and logging in as them |
| `src-tauri/src/backup.rs` | Backups: counting records, Bulk API exports, file downloads, backups of changes and `backup.json` |
| `src-tauri/src/backup_plan.rs`, `backup_meta.rs`, `backup_zip.rs` | Each connection's backup plan and schedule, history and retention, the metadata part of a backup, and zipped backups |
| `src-tauri/src/restore.rs` | Restoring from a backup: comparing it with the org, undeleting, inserting again with new Ids, re-pointing lookups, rolling back fields, and the log |
| `src-tauri/src/orginfo.rs` | Org details, limits, licenses, installed packages and Digital Wallet |
| `src-tauri/src/health.rs` | The Health Check: Salesforce's score and settings, and the checks sfDesk adds |
| `src-tauri/src/records.rs` | Deleting the records picked in query results |
| `src-tauri/src/dataio.rs` | Reading CSV and Excel files, checking their rows, and Bulk API loads and exports |
| `src-tauri/src/orgcopy.rs`, `orgcopy_rules.rs` | Copying records between orgs of the same family: reading, matching, re-pointing lookups and the log; and the rules that need no org to test |
| `src-tauri/src/guard.rs` | Checks with the org itself whether it is production before Apex runs |
| `src-tauri/src/install.rs` | First-run download and signature check of the CLI installer |
| `src-tauri/src/net.rs` | The few web requests sfDesk makes itself: the CLI's latest version and its installer |
| `scripts/` | Release helpers: the updater's `latest.json`, the Homebrew cask, this README's automatic sections and the website build |
| `site/` | The [website](https://iahmadezzat.github.io/sfdesk/). `npm run site` builds it into `_site/` with the latest release's downloads and the FAQ above |
| `llms.txt` | A short summary of sfDesk with links, for AI assistants and agents |
| `docs/` | The release test plan and the screenshots in this README and on the website |
| `.github/workflows/` | Checks, releases, this README's automatic sections and the website |

## Releases

Releases are automatic:

1. Every pull request is squash-merged with a [Conventional Commits](https://www.conventionalcommits.org) title, such as `feat: add query tab` or `fix: keep the alias when signing in again`.
2. A release pull request keeps itself up to date with the next version number and the changelog.
3. Merging it tags the version and builds signed installers for macOS and Windows into a draft release.
4. Only when every installer built and the update file covers every platform is the release published, and the Download and What's new sections above refreshed. A failed build leaves a draft nobody sees, so the app keeps offering the last good version.
5. The Homebrew cask in [iahmadezzat/homebrew-tap](https://github.com/iahmadezzat/homebrew-tap) is rewritten for the new version, with the checksums of both Mac disk images.
6. The [website](https://iahmadezzat.github.io/sfdesk/) is rebuilt with the new download links.
7. The Winget workflow sends the new version to [winget](https://github.com/microsoft/winget-pkgs) as a pull request, with manifests from `scripts/winget-manifests.mjs`.
8. The Microsoft Store workflow builds the Store package: one MSIX bundle for x64 and Arm64, from `scripts/msix-package.mjs`. It's kept as an artifact of the run (`sfDesk-<version>-microsoft-store`), to upload in Partner Center under sfDesk → Packages and submit for certification. Once Microsoft passes it, the Store signs it and updates Store installs, so the Store copy doesn't use the app's own updater.

Once Windows signing is switched on, step 3 has one more part: the Windows installers go to SignPath in one signing request, and the release waits until a maintainer approves it there (up to five hours). See the [code signing policy](#code-signing-policy).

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
| `HOMEBREW_TAP_DEPLOY_KEY` | The private half of a deploy key that can write to the `homebrew-tap` repository and nothing else, so releases can update the cask. Make one with `ssh-keygen -t ed25519 -N "" -C "sfdesk releases" -f sfdesk-tap`, add `sfdesk-tap.pub` under the tap's **Settings → Deploy keys** with **Allow write access**, paste `sfdesk-tap` into this secret, then delete both files. |

Under **Settings → Pages**, set **Source** to **GitHub Actions**, so the Website workflow can publish the site.

**winget.** Fork [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs) to the maintainer's account, then add a `WINGET_TOKEN` secret: a classic personal access token from that account with only the `public_repo` scope (fine-grained tokens can't open pull requests to winget-pkgs). The Winget workflow runs after every release, and **Run workflow** on it sends the latest release straight away. Until both exist it only warns.

**Microsoft Store.** sfDesk is [in the Microsoft Store](https://apps.microsoft.com/detail/9NH1W0H6HVBZ) as Store ID `9NH1W0H6HVBZ`, and `scripts/msix-package.mjs` carries its package identity. The package asks only for `runFullTrust`; Microsoft turned down `unvirtualizedResources`, so the Store copy leaves CLI updates and plugin installs to the terminal. Store package versions can't start with 0. Running the Microsoft Store workflow by hand packages the latest release again.

**Windows signing with SignPath.** Once [SignPath Foundation](https://signpath.org) has accepted sfDesk and the SignPath project is set up with the GitHub.com trusted build system, the SignPath GitHub App and the artifact configuration in `.signpath/artifact-configuration.xml`:

| Name | Kind | What it is |
| --- | --- | --- |
| `SIGNPATH_API_TOKEN` | Secret | The API token of a SignPath user that can submit signing requests to the project |
| `SIGNPATH_ORGANIZATION_ID` | Variable | The SignPath organization ID. Setting it switches Windows signing on. |
| `SIGNPATH_PROJECT_SLUG` | Variable | Only if the project isn't `sfdesk` |
| `SIGNPATH_SIGNING_POLICY_SLUG` | Variable | Only if the signing policy isn't `release-signing` |

Variables go under **Settings → Secrets and variables → Actions → Variables**. Without `SIGNPATH_ORGANIZATION_ID` the Windows installers are published unsigned, as before.

Keep the updater private key safe: if it is lost, installed copies can no longer verify updates.
</details>

## Code signing policy

The macOS app is signed with an Apple Developer ID certificate and notarized by Apple. The Microsoft Store copy is signed by Microsoft when the Store publishes it. The Windows installers on the releases page aren't code-signed yet. The release workflow is ready to sign them through [SignPath Foundation](https://signpath.org)'s free program for open-source projects, and sfDesk will apply again as it grows.

- Committers and reviewers: [Ahmad Ezzat](https://github.com/iahmadezzat)
- Approvers: [Ahmad Ezzat](https://github.com/iahmadezzat)

Only installers built by this repository's [release workflow](.github/workflows/release.yml) on GitHub-hosted runners, from this repository's own source code, get signed, and a maintainer approves every Windows signing request by hand. Changes from other contributors are reviewed before they're merged.

**Privacy.** sfDesk doesn't send information to any other networked system unless you ask it to. Your org data goes between your computer and Salesforce, through the Salesforce CLI, when you act. The one thing it does on its own is a daily update check that asks GitHub for the newest sfDesk and Salesforce's download site for the newest Salesforce CLI version (or the npm registry, if you installed the CLI with npm or that site doesn't answer). You can turn it off in **Settings → General → Check for updates automatically**. [PRIVACY.md](PRIVACY.md) has the full privacy policy, and [SECURITY.md](SECURITY.md) explains how sign-ins are handled.

## Contributing

Bug reports, ideas and pull requests are welcome.

- **Found a problem?** [Report it](https://github.com/iahmadezzat/sfdesk/issues/new?template=bug.yml).
- **Want something added?** [Suggest a feature](https://github.com/iahmadezzat/sfdesk/issues/new?template=idea.yml).
- **Found a security problem?** Report it privately, as [SECURITY.md](SECURITY.md) explains, not in a public issue.
- **Want to send code?** [CONTRIBUTING.md](CONTRIBUTING.md) covers setting up, naming pull requests and the checks to run.

## Credits

sfDesk is made and maintained by [Ahmad Ezzat](https://ahmadezzat.me).

It's built with [Tauri](https://tauri.app), [React](https://react.dev) and the official [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli), with icons by [Lucide](https://lucide.dev), and relies on the open-source packages listed in `package.json` and `src-tauri/Cargo.toml`. Thanks to everyone who reports problems, suggests ideas and sends pull requests.

## License

[Apache 2.0](LICENSE). Salesforce and Salesforce CLI are trademarks of Salesforce, Inc.
