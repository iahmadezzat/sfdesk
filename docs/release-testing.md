# Release testing

CI builds sfDesk and runs its tests on macOS, Windows and Linux, but it can't
show that a packaged app installs, signs in, installs the Salesforce CLI or
updates itself on a real computer. This is the checklist for that. Run it before
the first public release, then for any release that changes installing, updating
or signing.

## Where releases come from

- `main` is the release branch. `.github/workflows/release.yml` runs on pushes to
  `main`: release-please opens a release pull request, and merging it tags the
  version and creates the GitHub release as a **draft**.
- The installers are built and uploaded to that draft. It is published only when
  all four builds succeed and `latest.json` has a signed update for every
  platform. Until then nobody sees it: the updater
  (`releases/latest/download/latest.json`) and the README keep pointing at the
  last published release.
- `review/v0.1` is the review branch for the first version. After it is approved
  it becomes one commit on `main`, `main` becomes the default branch, and
  `review/v0.1` is deleted.

Before the first release, add the `TAURI_SIGNING_*` and `APPLE_*` secrets (see
the README). Without them the macOS builds fail, and the release stays a draft.

## What CI already checks

- Types, interface tests and the interface build.
- Rust format, lint and tests on macOS, Windows and Linux, including that the
  installer check refuses a file that isn't a signed Salesforce installer
  (`install.rs`, `refuses_unsigned_installers`).

## Checklist

Write down the computer, its system version and chip, how sfDesk and the CLI were
installed, both versions, and the result. Use a clean user account, or a virtual
machine, for the first-run steps.

### 1. Install and open

| Build | Test on |
| --- | --- |
| `sfDesk_<v>_aarch64.dmg` | Mac with Apple silicon, macOS 12 or later |
| `sfDesk_<v>_x64.dmg` | Intel Mac (Rosetta on Apple silicon is not the same test) |
| `sfDesk_<v>_x64-setup.exe` and `.msi` | Windows 10 and 11, x64 |
| `sfDesk_<v>_arm64-setup.exe` | Windows 11 on ARM |

- [ ] macOS opens it without a "can't be checked for malicious software" warning
      (signed and notarized).
- [ ] Windows: while signing is off, it shows the SmartScreen notice the README
      describes, then installs and opens. Once SignPath signing is on, the file's
      **Properties → Digital Signatures** names SignPath Foundation, the install
      prompt shows it as the verified publisher, and SmartScreen shouldn't warn.
      The release's **Sign the Windows installers** job checked each signature.
- [ ] The window, sidebar, light, dark and colorful themes look right.
- [ ] The sfDesk icon shows in the Dock, ⌘Tab, Stage Manager and Finder (macOS),
      and in the taskbar and Start menu (Windows). A `tauri dev` run shows a blank
      icon in Stage Manager; that's expected, it has no app bundle.
- [ ] Uninstall works and leaves the Salesforce CLI and its sign-ins alone.
- [ ] Once sfDesk is in winget, the Winget run after the release opened a pull
      request in microsoft/winget-pkgs. After it merges,
      `winget install AhmadEzzat.sfDesk` installs the new version and
      `winget uninstall AhmadEzzat.sfDesk` removes it.
- [ ] Microsoft Store: the **Microsoft Store package** job passed, including its
      test install. Once Partner Center has published the version, the Store
      copy installs from the Store without a SmartScreen notice, opens, and its
      Updates popover says the Microsoft Store keeps it up to date. Sign-ins
      and queries made from it show up in the terminal's `sf` too, and a CLI
      update or Code Analyzer install shows the terminal command with Copy
      instead of running it.
- [ ] The release's **Update the Homebrew cask** job passed, and the tap's own
      check installed the new version on Apple silicon and Intel. On a Mac,
      `brew install --cask iahmadezzat/tap/sfdesk` installs it and
      `brew uninstall --cask sfdesk` removes it.

### 2. First run without the Salesforce CLI

- [ ] On an account without `sf`, sfDesk offers to install it.
- [ ] Install downloads Salesforce's installer, accepts its signature, runs it, and
      sfDesk then finds `sf` without a restart. If it refuses the installer, the
      message names the signer it found: note it, so `install.rs` can match it.
      On macOS the check is pinned to what `pkgutil --check-signature` printed
      for `sf-arm64.pkg` on 2026-12-01: "Developer ID Installer: salesforce.com
      (62J96EUJ9N)". On Windows, note the signer the message names if it refuses.
- [ ] "Locate" accepts a pasted path to an existing `sf`.
- [ ] With no network, the download fails with a clear message and nothing runs.

### 3. Updating the Salesforce CLI

- [ ] Installed with Salesforce's installer: Check for updates finds a newer CLI
      and Update runs `sf update stable`.
- [ ] Installed with npm (`npm install -g @salesforce/cli` at an older version):
      Update runs `npm install --global @salesforce/cli@latest`.
- [ ] Both: the version shown afterwards is the new one.
- [ ] On a network that inspects HTTPS (company proxy, VPN or antivirus web
      protection, with its certificate trusted by the computer), the check still
      finds the CLI version instead of "invalid peer certificate: UnknownIssuer".
- [ ] On a network that blocks npm: with the CLI from Salesforce's installer, the
      check still finds the version and Update works. With an npm install, it says
      the network may be blocking npm, with the technical text under Details.

### 4. Updating sfDesk

Needs two published releases, N and N+1.

- [ ] With N installed, Check for updates offers N+1.
- [ ] On N+1 the sidebar shows no updates card. On N it shows one; Later hides it
  until a newer version, and the About window's Check for updates still finds it.
- [ ] Update downloads it, checks its signature, installs it and reopens as N+1,
      on each platform in step 1.
- [ ] On macOS, with sfDesk kept in the Dock, it reopens in that same Dock icon,
      with no second icon (needs N to include the restart fix from 0.2.1).
- [ ] Settings and connections are unchanged after the update.
- [ ] A release whose `latest.json` signature doesn't match is refused (for
      example, edit one signature in a test release's `latest.json`).

### 5. A failed release stays hidden

- [ ] Make one build fail on purpose (for example, run the release without the
      Apple secrets). The release stays a draft, the README is not changed, and
      installed copies are not offered an update.

### 6. Real orgs

- [ ] Connections: sign in, rename, set default, sign out, check status, against a
      production org, a sandbox, a Developer Edition org and a scratch org.
- [ ] Copy login link, from a connection's right-click menu, its details and ⌘K:
  paste it in another browser and it signs in to that org (a scratch org opens
  on Home); paste it again and it doesn't. The link isn't in Windows' clipboard
  history (Win+V), and can't be pasted on an iPhone next to the Mac. With Show sf commands on, the bar shows the command, never
  the link.
- [ ] Open in a private window, from a connection's right-click menu and its
  details, with Chrome and then Microsoft Edge as the default browser, on macOS
  and Windows, with the browser already open and closed: it opens in an
  Incognito or InPrivate window each time.
- [ ] Add a connection, press Cancel while it waits for the browser, then add it
      again right away: the second sign-in starts (port 1717 was freed). With a
      `sf org login web` left waiting in Terminal, Add a connection says so and
      "Stop it and continue" stops it and signs in.
- [ ] Export and import connections, with and without sign-ins, between two
      computers.
- [ ] Group by org: a production org lists its sandboxes and the scratch orgs
      its Dev Hub made; a sandbox signed in as another user still joins its
      production org; moving a connection in its details sticks after a restart.
- [ ] Query, GraphQL and Apex on each kind of org. A production org asks before
      Apex runs even when its category in sfDesk is changed to Developer.
- [ ] Apex, Run selection: select lines in the middle of a script (one starting
      mid-line too). Run turns into Run selection and only those lines run. A
      compile error, an exception and the debug lines name the editor's line
      numbers, and the log's "Execute Anonymous" lines at the top are just the
      selection. The selection stays marked after clicking Run; a click in the
      editor or selecting everything turns it back into Run.
- [ ] Record panel: open a record from Query and from GraphQL results, follow a
      lookup and come back, edit a text, number, checkbox, date, picklist and
      lookup field, and see a validation rule's message. A production org asks
      before saving. Open in Salesforce opens the right record.
- [ ] Schema: an object with many fields, a custom object, a Tooling API object,
      and Query this object.
- [ ] Schema diagram: tick a dozen objects, including one that looks up to
      itself and a master-detail pair. Pinch and ⌘-scroll zoom, two-finger
      scroll moves around, cards drag, Tidy up lays them out again. Save as PNG
      and SVG (both open from Downloads) and paste Copy as Mermaid into a GitHub
      comment preview. The diagram is still there after a restart.
- [ ] Import: in a sandbox, insert Contacts from a CSV file (with a lookup found
      by an external ID) and from an Excel sheet; update, upsert by an external
      ID, delete and hard delete. Rows with problems are left out and can be
      saved; failed rows show Salesforce's reason and save as CSV and Excel. A
      Windows-1252 CSV file and one with semicolons read correctly. Stop a big
      job halfway. A production org asks before loading.
- [ ] Export: an object with picked fields and a filter, and a query with
      Account.Name, as CSV, Excel and JSON, with and without deleted records. A
      query with no records says so. The files open from Downloads.
- [ ] Pools: fill a pool of two from a Dev Hub, take one, replace one that
      expires tomorrow, and delete one. A Dev Hub at its daily limit says so
      before creating anything.
- [ ] Expiry reminders: a scratch org that expires within the chosen window shows
      the banner, and a system notification while sfDesk is in the background,
      on macOS and on Windows.
- [ ] Code Analyzer: on a machine without the plugin, Install adds it. Scan a real
  project with each engine, with Java and Python found and missing, with and
  without its `code-analyzer.yml`. Every report kind opens from Downloads.
  A scan with more than 50,000 violations (all PMD rules on a big project) lists
  the 50,000 most severe, counts all of them, and still saves its reports.
  Choose folder… opens the system picker on macOS and Windows.
- [ ] Packages: with a Dev Hub that has an unlocked package, build a version with
  and without code coverage, with a key, and one that fails. Release a version
  that's ready. Install one in a scratch org, and in a production org (it asks
  once more). Create a package for a new folder and check `sfdx-project.json`.
- [ ] Sandboxes: on a production org that's fine to change and has a free
  Developer license, create a Developer sandbox with a connection name. It shows its progress, sfDesk signs in when it's done and the
  connection appears. Refresh it with "Switch to the new copy" off, then
  Activate. The old connection says it's from before the refresh until Sign in
  again. Clone it, then delete the clone and its connection. A Developer
  Edition org says it can't have sandboxes. The list matches Setup's (no old
  deleted sandboxes). New sandbox → Partial Copy lists the org's templates. A
  sandbox whose production org isn't connected says so. The ⋯ menu on the last
  row opens above it.
- [ ] Deploy & Retrieve: in a sandbox, with a real project, pick from the project,
  from the org and from a `package.xml`, and Compare: changed, new and org-only
  files match `sf project deploy preview`, and the diff matches the files.
  Validate with named tests, then quick deploy it from Deployment status.
  Deploy a change that fails to compile and one whose test fails, and check
  the file, line and message. Retrieve a changed class and a new one, and check
  the project's files. Save the picks as a `package.xml` and open it again. A
  scratch org with source tracking offers Ignore conflicts. A production org
  asks before deploying and before quick deploying, not before validating.
  Validate with Relevant tests (beta) and check the tests Salesforce ran. Put
  a field translation directly in `objectTranslations/`: the project list
  names it, Ignore this file adds it to `.forceignore`, and the list loads.
  Edit a class from the project list, Save, and check the file (a CRLF file
  keeps CRLF). Change it in another editor, then Save in sfDesk: it asks, and
  both choices do what they say. Save and deploy a class with a compile error
  and check the error's line; on production it asks first.
- [ ] Project folder per connection: set one in a connection's details. With it
  active, Deploy & Retrieve, Code Analyzer and Packages open that folder;
  switching to another connection with a folder opens its folder, and one
  without a folder leaves the page's folder as it was.
- [ ] Deployment status: lists deploys started from Setup (a change set) and from
  the CLI, follows a running one, and cancels it after asking. Open in Setup
  opens Deployment Status. With the tab open and nothing running, a deploy
  started from the CLI shows up within 15 seconds without a click, then
  updates every 5 seconds until it ends.
- [ ] ⌘R (Ctrl+R and F5 on Windows) refreshes the page on screen on every page
  with a refresh button, also with the caret in an editor, and never reloads
  the whole app (on Windows the webview would otherwise). With the record panel
  open it reloads the record; while editing the record it does nothing. ⌘K lists
  the page's refresh with its keys.
- [ ] Jobs: in a sandbox, start a batch job, a queueable and a future call from
  Anonymous Apex, and schedule an Apex class. Apex jobs and Scheduled jobs
  match Setup's Apex Jobs and Scheduled Jobs pages, with the class names, batch
  progress and next run times. A failed job shows Salesforce's error. Abort a
  queued job and a running batch together, and unschedule the class; the lists
  update and Setup agrees. Abort a job that finishes while the dialog is open:
  it stays Completed. A schedule made by someone in another time zone names
  that zone. A production org asks before aborting.
- [ ] Org Info, Health Check: on a production org, a sandbox and a Developer
  Edition org, the score and settings match Setup's Health Check, and Open in
  Setup opens it. The admins, Process Builder and failed job lists match Setup.
  As a user without View Setup and Configuration, the parts it can't read say
  why and the rest still show.
- [ ] Org Info, Compare: a production org with its sandbox, and with a Developer
  Edition org. Coverage, limit maximums, license totals and package versions
  match each org's own tabs and Setup. An org whose sign-in expired shows one
  message with Sign in again, and the comparison fills in after signing in.
- [ ] Users: in a sandbox, search by name, username and email, and check the
  Active, Frozen and Inactive lists against Setup → Users, and the count on
  each tab (All is active plus inactive). Edit a test user: the panel opens
  ready to change every field; change the title and time zone, review and
  save, and the list, details and counts update. Deactivating a user moves
  them from Active to Inactive in the counts. Assign two
  permission sets and a group at once, then one the user's license doesn't
  allow: the rest still go on and the refused one says why. Remove one. Freeze
  and unfreeze a user and check Setup. Lock a test user out with wrong
  passwords, then Unlock (this updates `UserLogin.IsPasswordLocked`). Reset a
  password: the email arrives, the temporary password works once, and a locked
  user is let in. Log in as a user, in a normal and a private window, with
  "Administrators Can Log in as Any User" on and off (ApexphiDev asks you to
  verify your identity first). Salesforce's own users, such as Insights
  Integration and Automated Process, show as System and can't be frozen,
  unfrozen, reset or logged in as. As a user without Manage
  Users, the page says what's missing. On a production org every change
  shows the production warning first, even when its category in sfDesk is
  changed to Developer.
- [ ] Backup: on a Developer Edition org or sandbox, choose a folder and check
  the counts on the With records, Empty and Can't count tabs against a few
  `SELECT COUNT()` queries. Back up with files and metadata off: every picked
  object has a CSV in data/ with the counted records, Task and Event leave out
  deleted rows, and backup.json lists anything that failed and why. Stop one
  halfway: what it copied stays and the rest show as not reached. Turn on files
  with a few attachments, documents and a Salesforce File with two versions:
  files/ holds each once (the latest version), files/files.csv says where each
  belongs, and the sizes match Setup. Turn on metadata: metadata/ has a
  package.xml and `sf project deploy start --metadata-dir metadata
  --dry-run` accepts it. Turn on Copy only what changed, edit one record and
  delete another, and back up again: only those two rows are in the CSV, the
  deleted one with IsDeleted true, and objects with no changes say so. Set a
  daily schedule a few minutes ahead with sfDesk in the background: it starts by
  itself and a notification says how it went; quit sfDesk past the time and
  open it again, and the missed one runs about two minutes later. Keep 3, then
  back up until older ones are deleted, and check the newest full backup stays.
  History lists them, Details compares two full backups, Show in Finder or File
  Explorer opens the folder, and Delete removes one after asking. Turn on Zip
  each backup and back up again: the folder becomes one .zip that Finder or File
  Explorer opens (one folder inside, backup.json first), History lists it with
  its zip size, Details and Delete work on it, and the next Copy only what
  changed backup builds on it. Stop one while it zips: it stays a folder. On
  Windows, use a folder whose path has spaces and an ampersand.
- [ ] Restore, on a Developer Edition org or sandbox (never production): back up
  Account, Contact, Opportunity, Attachment and a custom object, with files on.
  Then delete an Account with a Contact and an Opportunity under it, delete
  another record and empty it from the Recycle Bin, and edit a few fields on
  other records. Pick Restore… on the backup and compare those objects: the
  deleted, in-the-bin and changed counts match, and the changed fields are
  named. Put back and roll back one field only: records in the bin come back
  with their old Ids; the emptied one comes back with a new Id, its children
  point at the new parent and its attachment is attached again; only the picked
  field changes back. The log folder next to the backup has a CSV per object
  (old Id, new Id, action, problem) and restore.json. Restore from a backup of
  changes (it reads the full one before it too), and from a zipped backup. A
  record a validation rule refuses shows in the refused list with its reason.
  Stop one halfway: what was written stays and the log says so. Restoring into
  a production org shows the production warning first.
- [ ] Copy between orgs (Import & Export), between two sandboxes or a Developer
  sandbox and a test org of the same family, never into production: the lists
  show only the family's connections. Copy accounts with contacts,
  opportunities, their products and a custom object that has a lookup to
  itself. The check changes nothing; its new, same and different counts match a
  few queries, and it names the fields that differ. Copy, then open a few
  records in the target: parents, price book, record type and owner are right,
  and emails end in .invalid. Check again: everything is already there. Change
  a record in the target and copy the other way: only that one differs, and
  Update brings back its value but not the .invalid email. Turn off Bring the
  records they point to: the check says which lookups stay blank. A record a
  validation rule refuses is listed with its reason. Records under it that need
  it fail too; the others go in, listed as missing it, and a new check offers to
  update them once it's in. Stop one halfway: what was added stays, the log says so, and a
  new check finds it. The log folder in Downloads has a CSV per object and
  copy.json. With a production org as the target, stop at the red Copy to
  production button. On Windows, use connections whose names have spaces.
- [ ] Connections: with nothing clicked, and again after clicking a row, ticking a
  checkbox and choosing a grouping with the mouse, typing goes to the search box
  and replaces the last search. Space still ticks a focused checkbox, letters
  still pick an option in a drop-down reached with Tab, and typing in a text
  field, a dialog, the connection picker or ⌘K stays there.
- [ ] Settings, Shortcuts: give ⌘4 another page, swap two, and set one to No page.
  On Windows, going through a list with the arrow keys changes only that key and
  the one the page came from.
  The keys open what they say, from the number row and from a real number
  keypad, and the sidebar's tooltips and ⌘K show them. On Windows with Num Lock
  off the keypad does nothing. The choices are still there after a restart, and
  Use the sidebar's order puts the first ten pages back.
- [ ] Delete scratch org, from a connection's right-click menu, its details and
  with two ticked: the orgs are gone from the Dev Hub's Active Scratch Orgs and
  from `sf org list`. With the Dev Hub's connection removed, the dialog says to
  add it. When deleting the default org fails (a user without the permission), it is
  still the default org.
- [ ] Terminal, on a real Mac and a real Windows PC (CI only tests the core there,
  and the page has only been tried in the preview and a Linux build). It opens
  in the active connection's project folder with your own prompt, aliases and
  colors, `sf org list` draws a table without gaps, and accents, emoji and
  Arabic look right. `git log`, `vim` or `top` fill the window and follow it
  when it's resized. Hold a key, paste a long text and print a big file:
  nothing is lost or out of order, and Ctrl+C stops it at once.
  - macOS: ⌘T, ⌘W (closes the tab, not the window, also right after closing
    another tab with its ✕ and while sfDesk asks about a running command), ⇧⌘], ⌃Tab, ⌘C, ⌘V, ⌘←, ⌘→
    and ⌘⌫, ⌥← and ⌥→ go by word, an emoji picked with ⌃⌘Space shows once, and
    right-click has Copy and Paste. ⌘K, ⌘1 and ⌘R still work.
  - Windows: Ctrl+C copies a selection and otherwise stops the command. Ctrl+V,
    Ctrl+Shift+C, Ctrl+Shift+T and Ctrl+Shift+W work, Ctrl+R searches the
    history, and AltGr types @ and \. With PowerShell 7 installed that one opens.
    Ctrl+Shift+R and Ctrl+F5 don't reload sfDesk. Closing a tab during
    `Start-Sleep 100` asks first. Print long lines, then make the window narrower
    and wider: none are doubled or misplaced (try Windows 10 too).
    In the Microsoft Store copy the page says to install things elsewhere.
  - ⌃` (Ctrl+` on Windows) opens it from Query with the caret in the editor, and
    pressed again goes back to the editor. Try it on a keyboard that isn't US too.
  - Settings, Terminal: each style shows at once in the open tabs, a light or dark
    one stays when the system changes, a font that's installed is used and
    `vim` still fills the window after the text size changes. All of it is
    still there after a restart.
  - Start `sf project deploy start` or `sleep 100`, visit another page and come
    back: it's still going. Closing its tab asks first. Quit sfDesk with a
    command running: it stops, and nothing is left in Activity Monitor or Task
    Manager.
- [ ] Settings: hiding Packages removes it from the sidebar and ⌘K, and the page
  shortcuts still match the sidebar. Hiding pools removes Pools and the "In pool"
  label from Connections.
- [ ] Saved queries, scripts and the ⌘K palette (Ctrl+K on Windows) work after
      a restart.

## Results

| Date | Step | Computer and system | Chip | sfDesk | sf | Installed with | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | | |

## Not supported

- Linux: no installers or updates. It is used only to build and test in CI.
- macOS 11 and earlier (the minimum is macOS 12).
- Windows on ARM has no `.msi`; it uses the setup `.exe` only.
