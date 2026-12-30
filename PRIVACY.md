# Privacy

sfDesk is a desktop app for the Salesforce CLI. It has no account, no analytics and no ads, and it doesn't send information about you or your use of the app to its maintainer or to anyone else.

## What goes over the network

- **Your Salesforce orgs.** When you act (sign in, run a query, deploy, open a record and so on), sfDesk runs the official Salesforce CLI (`sf`), and the data goes between your computer and Salesforce. Salesforce's own privacy terms cover what it receives.
- **Update checks.** Once a day sfDesk asks GitHub for the newest sfDesk and Salesforce's download site for the newest Salesforce CLI version (or the npm registry, if you installed the CLI with npm or Salesforce's site doesn't answer). These requests carry no information about you beyond what any web request carries, such as your IP address. You can turn them off in **Settings → General → Check for updates automatically**. The Microsoft Store copy doesn't ask GitHub, because the Store updates it.
- **Installing the Salesforce CLI.** If you ask sfDesk to install the CLI, it downloads Salesforce's installer from developer.salesforce.com.
- **ApexGuru** in Code Analyzer sends the code you choose to scan to the Salesforce org you're connected to, for Salesforce to analyze. Nothing else in Code Analyzer leaves your computer.
- **The Terminal page** runs the commands you type, and those reach whatever they normally reach. sfDesk doesn't record or send what you type or what they print.

## What stays on your computer

- **Sign-ins** stay in the Salesforce CLI. sfDesk doesn't store passwords or tokens. The one exception is a connections file you export with sign-ins included, which is locked with a password you choose.
- **Settings, saved queries and scratch org pools** are files in sfDesk's settings folder on your computer.
- **Files you save**, such as query results, logs and reports, go to your Downloads folder.

## The Microsoft Store

If you install sfDesk from the Microsoft Store, Microsoft handles the download and updates under the [Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement). The maintainer sees only the totals Partner Center reports, such as install counts.

## Questions

Open an issue at [github.com/iahmadezzat/sfdesk/issues](https://github.com/iahmadezzat/sfdesk/issues). [SECURITY.md](SECURITY.md) explains how sfDesk handles sign-ins and org data in more detail.
