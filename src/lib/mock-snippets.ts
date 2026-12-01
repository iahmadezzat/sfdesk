// Saved queries and scripts for the browser preview: an in-memory store with a
// few realistic examples of each kind. It checks values the way the Rust core
// does (src-tauri/src/snippets.rs), so the preview shows the same errors.

import type { Backend } from './backend';
import { MAX_SNIPPETS, nameProblem, textProblem, type Snippet, type SnippetKind } from './snippets';
import type { SfError } from './types';

const DAY = 86_400_000;

function examples(now: number): Snippet[] {
  const s = (n: number, kind: SnippetKind, name: string, text: string, days: number, tooling = false): Snippet => ({
    id: `s00000000000000${n.toString(16).padStart(2, '0')}`,
    kind,
    name,
    text,
    tooling,
    created: now - days * DAY,
    updated: now - days * DAY,
  });
  return [
    s(1, 'soql', 'Open cases by priority', 'SELECT Id, CaseNumber, Subject, Priority, Status, Owner.Name\nFROM Case\nWHERE IsClosed = false\nORDER BY Priority, CreatedDate DESC\nLIMIT 200', 2),
    s(2, 'soql', 'Opportunities closing this quarter', 'SELECT Id, Name, StageName, Amount, CloseDate, Account.Name\nFROM Opportunity\nWHERE CloseDate = THIS_QUARTER AND IsClosed = false\nORDER BY CloseDate', 9),
    s(3, 'soql', 'Users who never signed in', 'SELECT Id, Name, Username, Profile.Name, CreatedDate\nFROM User\nWHERE IsActive = true AND LastLoginDate = null', 21),
    s(4, 'soql', 'Apex classes changed this week', 'SELECT Id, Name, ApiVersion, LastModifiedBy.Name, LastModifiedDate\nFROM ApexClass\nWHERE LastModifiedDate = LAST_N_DAYS:7\nORDER BY LastModifiedDate DESC', 4, true),
    s(
      5,
      'graphql',
      'Recent accounts with contacts',
      `query RecentAccounts {
  uiapi {
    query {
      Account(first: 10, orderBy: { CreatedDate: { order: DESC } }) {
        edges {
          node {
            Id
            Name { value }
            Industry { value }
            Contacts(first: 5) {
              edges { node { Id Name { value } Email { value } } }
            }
          }
        }
      }
    }
  }
}
`,
      6,
    ),
    s(
      6,
      'graphql',
      'Big open opportunities',
      `query BigDeals {
  uiapi {
    query {
      Opportunity(
        where: { and: [{ IsClosed: { eq: false } }, { Amount: { gt: 50000 } }] }
        orderBy: { Amount: { order: DESC } }
        first: 25
      ) {
        totalCount
        edges {
          node {
            Id
            Name { value }
            Amount { value }
            StageName { value }
            CloseDate { value }
          }
        }
      }
    }
  }
}
`,
      14,
    ),
    s(
      7,
      'apex',
      'Reset demo data',
      `// Deletes the demo accounts, then makes five fresh ones.
delete [SELECT Id FROM Account WHERE Name LIKE 'Demo %'];
List<Account> accounts = new List<Account>();
for (Integer i = 1; i <= 5; i++) {
    accounts.add(new Account(Name = 'Demo ' + i, Industry = 'Technology'));
}
insert accounts;
System.debug(accounts.size() + ' demo accounts created');
`,
      3,
    ),
    s(
      8,
      'apex',
      'Check governor limits',
      `System.debug('SOQL queries: ' + Limits.getQueries() + ' of ' + Limits.getLimitQueries());
System.debug('DML statements: ' + Limits.getDmlStatements() + ' of ' + Limits.getLimitDmlStatements());
System.debug('CPU time: ' + Limits.getCpuTime() + ' ms of ' + Limits.getLimitCpuTime());
System.debug('Heap: ' + Limits.getHeapSize() + ' of ' + Limits.getLimitHeapSize());
`,
      30,
    ),
    s(9, 'apex', 'Run the account clean-up batch', `Id jobId = Database.executeBatch(new AccountCleanupBatch(), 200);\nSystem.debug('Started job ' + jobId);\n`, 12),
  ];
}

function fail(message: string): never {
  const e: SfError = { kind: 'invalid', message, name: null };
  throw e;
}

const KINDS: SnippetKind[] = ['soql', 'graphql', 'apex'];
const GONE = "That saved item wasn’t found. It may have been deleted.";

export function mockSnippets(): Pick<Backend, 'snippetsList' | 'snippetSave' | 'snippetRename' | 'snippetDelete'> {
  const p = new URLSearchParams(window.location.search);
  let items: Snippet[] = p.get('nosnippets') ? [] : examples(Date.now());
  let next = 0x100;
  const wait = () => new Promise((r) => setTimeout(r, 120));
  return {
    async snippetsList() {
      return items.map((x) => ({ ...x }));
    },
    async snippetSave(d) {
      await wait();
      if (!KINDS.includes(d.kind)) fail('sfDesk saves SOQL queries, GraphQL queries and Apex scripts only.');
      const problem = nameProblem(d.name, d.kind, items, d.id ?? null) ?? textProblem(d.text);
      if (problem) fail(problem);
      const now = Date.now();
      const tooling = d.kind === 'soql' && d.tooling;
      if (d.id) {
        const old = items.find((x) => x.id === d.id && x.kind === d.kind);
        if (!old) fail(GONE);
        const s = { ...old, name: d.name.trim(), text: d.text, tooling, updated: now };
        items = items.map((x) => (x.id === s.id ? s : x));
        return { ...s };
      }
      if (items.length >= MAX_SNIPPETS) fail('sfDesk keeps up to 500 saved items. Delete some you no longer need first.');
      const s: Snippet = { id: `s${(next++).toString(16).padStart(16, '0')}`, kind: d.kind, name: d.name.trim(), text: d.text, tooling, created: now, updated: now };
      items = [...items, s];
      return { ...s };
    },
    async snippetRename(id, name) {
      await wait();
      const old = items.find((x) => x.id === id);
      if (!old) fail(GONE);
      const problem = nameProblem(name, old.kind, items, id);
      if (problem) fail(problem);
      const s = { ...old, name: name.trim(), updated: Date.now() };
      items = items.map((x) => (x.id === id ? s : x));
      return { ...s };
    },
    async snippetDelete(id) {
      await wait();
      if (!items.some((x) => x.id === id)) fail(GONE);
      items = items.filter((x) => x.id !== id);
    },
  };
}
