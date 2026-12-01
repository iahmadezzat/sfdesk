# Security

## Reporting a problem

Please report security problems privately, using **Report a vulnerability** on the repository's [Security tab](https://github.com/iahmadezzat/sfdesk/security/advisories/new). Don't open a public issue for them.

You'll get a reply within a few days. Once a fix is released, the report is credited unless you'd rather it wasn't.

## How sfDesk keeps your orgs safe

sfDesk manages Salesforce sign-ins, so it is built to handle as little secret material as possible.

- **The Salesforce CLI is the only credential store.** sfDesk never writes tokens, passwords or auth URLs to disk, except into a connections file you export with sign-ins (below), and keeps them in memory only as long as the action needs them.
- **Secrets are removed before the window sees them.** Everything `sf` prints is parsed in the Rust core. For sf's org and sign-in commands, fields such as `accessToken`, `refreshToken`, `clientSecret`, `sfdxAuthUrl`, `password`, `privateKey` and the session-bearing `url` from `sf org open` are dropped first, along with any text that is itself a token, a `force://` sign-in URL or a front-door link with a session. Query, GraphQL and Apex results are your org's data, so they are shown as they are, including fields that happen to be called `url` or `password`.
- **A fixed list of actions.** The window can only call named actions (list orgs, open an org, sign in, sign out, rename, set a default, run a query, run Apex, and so on). Each builds one `sf` command from checked values. There is no way to pass a raw command.
- **Queries only read.** The Query page runs `sf data query`, and the Rust core accepts only a single `SELECT` statement. The query reaches `sf` in a temporary file that is deleted afterwards, so it never passes through a command line that Windows would interpret. Saved CSV and JSON files go to your Downloads folder under a cleaned-up name and never replace an existing file.
- **Deleting records takes a confirmation.** Only records you tick in query results can be deleted, after a dialog that names the object, the count and the org. The Rust core checks every ID, accepts IDs of one object only and at most 10,000 at a time, and deletes them through the REST API's composite endpoint in the org the query ran on. Tooling API results can't be deleted.
- **Editing a record takes a review.** The record panel reads a record with `sf api request rest` by its checked ID. Saving sends only the fields you changed, as a `PATCH` the Rust core builds itself: the object name and record ID are checked, the ID can't be changed, values must be plain text, numbers, true, false or empty, and lookup values must be record IDs. The body reaches `sf` in a temporary file. Before saving, a review names the record and the org, and a production org asks once more.
- **Opening a record** in the browser runs `sf org open --path /{id}` with a checked record ID. The Rust core accepts only the org's home page, Setup or a record, never a path the window makes up.
- **GraphQL only reads.** The GraphQL page runs `sf api request graphql`, and the Rust core refuses any document with a `mutation` or `subscription`. Response headers are dropped before the window sees the response.
- **Anonymous Apex runs as you and can change data.** The Apex page runs `sf apex run`. The script reaches `sf` in a temporary file that is deleted afterwards. On a production org the page asks before the first run of each session. Saved logs go to Downloads like CSV files.
- **Debug logs and test runs change only what you ask.** Turning on logging creates or updates one trace flag for the user, Apex class or trigger you pick, for at most 24 hours, with a debug level sfDesk names `sfDesk_Standard`, `sfDesk_DebugOnly` or `sfDesk_Everything`. Logs are deleted only after you confirm, by their checked IDs. Apex tests run with `sf apex run test`; Salesforce rolls back the data tests create. Stopping a run sets its waiting classes to Aborted with a short anonymous Apex script.
- **Org Info only reads.** It runs `sf org list limits`, `sf package installed list` and a few queries. Digital Wallet calls Salesforce's `computeConsumption` action, which reports usage and changes nothing. The Schema page only reads too: it runs `sf sobject list` and `sf sobject describe`.
- **Saved queries and pools are plain files without secrets.** Saved SOQL, GraphQL and Apex are kept in `snippets.json`, and pools in `pools.json`, in sfDesk's settings folder. They hold names, the text you saved and pool settings (Dev Hub, edition, days, size, the usernames of the pool's orgs), never a sign-in. The Rust core checks every value before writing and writes each file in one step, so a crash can't leave half a file.
- **Pools only delete their own orgs.** Filling a pool creates scratch orgs one at a time with `sf org create scratch`, after checking the Dev Hub's limits. `sf org delete scratch` runs only for an org that is in the pool, after you confirm.
- **Expiry notifications say only what sfDesk writes.** The Rust core sends them itself, with text it builds from the org names and dates, so the window can't put other words in a system notification.
- **No shell.** Commands run as a program with an argument list, never through `sh`, `cmd` or PowerShell, so names can't smuggle in extra commands. Aliases, usernames and sign-in addresses are checked against strict patterns, and sign-in addresses must be HTTPS Salesforce domains.
- **Exported sign-ins are locked with your password.** Including sign-ins in an export is a choice you make each time. The Rust core reads each sign-in (the auth URL from `sf org display --verbose`) and seals the whole list, usernames included, with XChaCha20-Poly1305 under a key that Argon2id derives from your password (64 MiB, 3 passes). The password must be at least 12 characters and is never stored. A wrong password, or any change to the file, makes it refuse to open.
- **The window never sees a sign-in**, on export or import. An unlocked file stays in the Rust core until the Import dialog closes. Each sign-in reaches `sf org login sfdx-url` in a temporary file only your user account can read, deleted as soon as `sf` is done, and never as a command-line argument.
- **The CLI installer is verified** before it runs: on macOS its package signature must be valid and from Salesforce; on Windows its Authenticode signature must be valid and from Salesforce.
- **Updates are signed.** sfDesk only installs an update whose signature matches the public key built into the app.
- **A strict content security policy** keeps the window from loading or sending anything outside the app.

## Supported versions

Only the latest release gets security fixes. sfDesk updates itself, so staying current is one click.
