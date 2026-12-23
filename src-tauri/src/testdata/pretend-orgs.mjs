// The two pretend orgs of `fake-sf.mjs`: a production org and a sandbox made from
// it a while ago. What the sandbox got then has production's Ids; what each org
// made since has its own, and the same Id can't mean two things.

const YES = { createable: true, updateable: true, nillable: true }

/** `name type`, then flags: ! required, = unique, # external ID, ~ read only,
 *  + made on create only. Lookups say where they point: `Account.ParentId`. */
function field(text) {
  const [name, type, flags = ''] = text.split(' ')
  const to = type.startsWith('>') && type.slice(1).split('|')
  const has = (c) => flags.includes(c)
  return {
    name,
    label: name.replace(/__c$|Id$/, '').replace(/_/g, ' '),
    type: to ? 'reference' : type,
    ...YES,
    createable: !has('~'),
    updateable: !has('~') && !has('+'),
    nillable: !has('!'),
    unique: has('='),
    externalId: has('#'),
    autoNumber: has('*'),
    calculated: false,
    defaultedOnCreate: type === 'boolean' || name === 'OwnerId',
    referenceTo: to || [],
  }
}

function object(prefix, name, fields, createable = true) {
  const all = ['Id id ~', 'CreatedDate datetime ~', 'IsDeleted boolean ~', ...fields]
  return { prefix, name, label: name.replace(/__c$/, ''), createable, fields: all.map(field), records: [] }
}

const OWNER = 'OwnerId >User|Group !'

function schema() {
  const list = [
    object('005', 'User', ['Username string', 'IsActive boolean', 'Name string ~'], false),
    object('00G', 'Group', ['Type string', 'DeveloperName string'], false),
    object(
      '012',
      'RecordType',
      ['SobjectType string', 'NamespacePrefix string', 'DeveloperName string', 'IsPersonType boolean'],
      false,
    ),
    object('001', 'Account', [
      'Name string',
      'FirstName string',
      'LastName string',
      'PersonEmail email',
      'IsPersonAccount boolean ~',
      'PersonContactId >Contact ~',
      'Phone phone',
      'ParentId >Account',
      'RecordTypeId >RecordType',
      'Key_Contact__c >Contact',
      OWNER,
    ]),
    object('003', 'Contact', [
      'Name string ~',
      'FirstName string',
      'LastName string !',
      'Email email',
      'IsPersonAccount boolean ~',
      'AccountId >Account',
      'ReportsToId >Contact',
      OWNER,
    ]),
    object('07k', 'AccountContactRelation', [
      'AccountId >Account !+',
      'ContactId >Contact !+',
      'IsDirect boolean ~',
      'Roles string',
    ]),
    object('01t', 'Product2', ['Name string !', 'ProductCode string']),
    object('01s', 'Pricebook2', ['Name string !', 'IsStandard boolean ~', 'IsActive boolean']),
    object('01u', 'PricebookEntry', [
      'Name string ~',
      'Product2Id >Product2 !+',
      'Pricebook2Id >Pricebook2 !+',
      'UnitPrice currency !',
      'UseStandardPrice boolean',
      'IsActive boolean',
    ]),
    object('006', 'Opportunity', [
      'Name string !',
      'StageName string !',
      'AccountId >Account',
      'Pricebook2Id >Pricebook2',
      'Amount currency',
      OWNER,
    ]),
    object('00k', 'OpportunityLineItem', [
      'OpportunityId >Opportunity !+',
      'PricebookEntryId >PricebookEntry !+',
      'Product2Id >Product2 +',
      'Quantity double !',
      'UnitPrice currency',
      'TotalPrice currency',
    ]),
    object('500', 'Case', [
      'CaseNumber string ~*',
      'Subject string',
      'AccountId >Account',
      'ContactId >Contact',
      'ParentId >Case',
      OWNER,
    ]),
    object('801', 'Order', [
      'OrderNumber string ~*',
      'AccountId >Account !',
      'Status string !',
      'StatusCode string ~',
      'Pricebook2Id >Pricebook2',
      OWNER,
    ]),
    object('0Os', 'OrderStatus', ['ApiName string', 'SortOrder int', 'IsDefault boolean', 'StatusCode string'], false),
    object('802', 'OrderItem', [
      'OrderId >Order !+',
      'PricebookEntryId >PricebookEntry !+',
      'Product2Id >Product2 +',
      'Quantity double !',
      'UnitPrice currency !',
    ]),
    // A master-detail lookup, and an external ID no two invoices share.
    object('a01', 'Invoice__c', [
      'Name string',
      'Account__c >Account !+',
      'Number__c string =#',
      'Total__c currency',
    ]),
  ]
  return Object.fromEntries(list.map((o) => [o.name, o]))
}

function org(key, id, sandbox) {
  const objects = schema()
  objects.Organization = object(
    '00D',
    'Organization',
    ['Name string', 'IsSandbox boolean', 'OrganizationType string', 'TrialExpirationDate datetime'],
    false,
  )
  objects.Organization.records.push({
    Id: id,
    Name: 'Acme',
    IsSandbox: sandbox,
    OrganizationType: 'Enterprise Edition',
    TrialExpirationDate: null,
  })
  // `rules` refuse records with a value, and `slow` answers writes late (in ms).
  return { key, last: 1000, free: 100, cursors: [], rules: [], slow: 0, objects }
}

export function orgs() {
  const prod = org('5a', '00D5a0000000001AAA', false)
  const uat = org('7b', '00D7b0000000001AAA', true)
  const OLD = '2026-01-05T08:00:00.000+0000'
  const NEW = '2026-11-20T08:00:00.000+0000'

  /** Adds a record to `to`. `n` makes its Id: ones from before the sandbox share
   *  them, so `key` is '00' there. */
  const put = (to, name, n, rec, key = to.key, date = NEW) => {
    const o = to.objects[name]
    const Id = `${o.prefix}${key}${String(n).padStart(10, '0')}AAA`
    const full = { Id, CreatedDate: date, OwnerId: '005000000000001AAA', ...rec }
    if (!o.fields.some((f) => f.name === 'OwnerId')) delete full.OwnerId
    o.records.push(full)
    return Id
  }
  const both = (name, n, rec, uatRec = {}) => {
    put(uat, name, n, { ...rec, ...uatRec }, '00', OLD)
    return put(prod, name, n, rec, '00', OLD)
  }

  // From before the sandbox was made.
  const ann = both('User', 1, { Username: 'ann@acme.example', IsActive: true, Name: 'Ann' }, { Username: 'ann@acme.example.uat' })
  prod.me = uat.me = ann
  const bo = both('User', 2, { Username: 'bo@acme.example', IsActive: true, Name: 'Bo' }, { Username: 'bo@acme.example.uat', IsActive: false })
  const partner = both('RecordType', 1, { SobjectType: 'Account', DeveloperName: 'Partner' })
  const personal = both('RecordType', 2, { SobjectType: 'Account', DeveloperName: 'PersonAccount', IsPersonType: true })
  const mill = both('Account', 1, { Name: 'Old Mill', IsPersonAccount: false, Phone: '100', RecordTypeId: partner }, { Phone: '999' })
  const standard = put(prod, 'Pricebook2', 1, { Name: 'Standard Price Book', IsStandard: true, IsActive: true })
  const uatStandard = put(uat, 'Pricebook2', 1, { Name: 'Standard Price Book', IsStandard: true, IsActive: true })
  const grinder = both('Product2', 1, { Name: 'Grinder', ProductCode: 'GR' })
  put(prod, 'PricebookEntry', 1, { Product2Id: grinder, Pricebook2Id: standard, UnitPrice: 200, IsActive: true })
  put(uat, 'PricebookEntry', 1, { Product2Id: grinder, Pricebook2Id: uatStandard, UnitPrice: 200, IsActive: true })

  // Made in both orgs since, each with its own Id.
  const cy = put(prod, 'User', 3, { Username: 'cy@acme.example', IsActive: true, Name: 'Cy' })
  put(uat, 'User', 9, { Username: 'cy@acme.example.uat', IsActive: true, Name: 'Cy' })
  const reseller = put(prod, 'RecordType', 3, { SobjectType: 'Account', DeveloperName: 'Reseller' })
  put(uat, 'RecordType', 8, { SobjectType: 'Account', DeveloperName: 'Reseller' })
  // Only production has these.
  const di = put(prod, 'User', 4, { Username: 'di@acme.example', IsActive: true, Name: 'Di' })

  const group = put(prod, 'Account', 10, { Name: 'Group Holdings', IsPersonAccount: false })
  const harbor = put(prod, 'Account', 11, { Name: 'Harbor Coffee', IsPersonAccount: false, Phone: '555', ParentId: group, RecordTypeId: reseller, OwnerId: cy })
  put(prod, 'Account', 12, { Name: 'Harbor North', IsPersonAccount: false, ParentId: harbor, OwnerId: di })
  const pia = put(prod, 'Account', 13, { Name: 'Pia Harbor', FirstName: 'Pia', LastName: 'Harbor', PersonEmail: 'pia@home.example', IsPersonAccount: true, RecordTypeId: personal })
  const piaContact = put(prod, 'Contact', 13, { Name: 'Pia Harbor', FirstName: 'Pia', LastName: 'Harbor', Email: 'pia@home.example', AccountId: pia, IsPersonAccount: true })
  prod.objects.Account.records.at(-1).PersonContactId = piaContact

  // Lena reports to Max, who is read after them; Harbor's key contact is Lena.
  const lena = put(prod, 'Contact', 21, { Name: "Lena O'Neil", FirstName: 'Lena', LastName: "O'Neil", Email: 'lena@harbor.example', AccountId: harbor, IsPersonAccount: false, OwnerId: bo })
  const max = put(prod, 'Contact', 22, { Name: 'Max Berg', FirstName: 'Max', LastName: 'Berg', Email: 'max@harbor.example', AccountId: harbor, IsPersonAccount: false })
  prod.objects.Contact.records.find((r) => r.Id === lena).ReportsToId = max
  prod.objects.Account.records.find((r) => r.Id === harbor).Key_Contact__c = lena
  put(prod, 'AccountContactRelation', 1, { AccountId: harbor, ContactId: lena, IsDirect: true })
  put(prod, 'AccountContactRelation', 2, { AccountId: harbor, ContactId: max, IsDirect: true })
  put(prod, 'AccountContactRelation', 3, { AccountId: mill, ContactId: lena, IsDirect: false, Roles: 'Decision Maker' })

  // A new product in a new price book, sold.
  const brewer = put(prod, 'Product2', 5, { Name: 'Brewer', ProductCode: 'BR' })
  const wholesale = put(prod, 'Pricebook2', 5, { Name: 'Wholesale', IsStandard: false, IsActive: true })
  put(prod, 'PricebookEntry', 5, { Product2Id: brewer, Pricebook2Id: standard, UnitPrice: 900, IsActive: true })
  const price = put(prod, 'PricebookEntry', 6, { Product2Id: brewer, Pricebook2Id: wholesale, UnitPrice: 700, IsActive: true })
  const deal = put(prod, 'Opportunity', 31, { Name: 'Harbor machines', StageName: 'Proposal', AccountId: harbor, Pricebook2Id: wholesale, Amount: 1400, OwnerId: di })
  put(prod, 'OpportunityLineItem', 31, { OpportunityId: deal, PricebookEntryId: price, Product2Id: brewer, Quantity: 2, UnitPrice: 700, TotalPrice: 1400 })
  const order = put(prod, 'Order', 41, { OrderNumber: '00000041', AccountId: harbor, Status: 'Activated', StatusCode: 'Activated', Pricebook2Id: wholesale })
  put(prod, 'OrderItem', 41, { OrderId: order, PricebookEntryId: price, Product2Id: brewer, Quantity: 2, UnitPrice: 700 })

  // The sandbox's draft status has another name.
  const statuses = (to, draft) =>
    [['On Hold', 'Draft', false], ['Activated', 'Activated', false], [draft, 'Draft', true]].forEach(([ApiName, StatusCode, IsDefault], i) =>
      put(to, 'OrderStatus', i + 1, { ApiName, StatusCode, IsDefault, SortOrder: i + 1 }),
    )
  statuses(prod, 'Draft')
  statuses(uat, 'Entwurf')

  const first = put(prod, 'Case', 51, { CaseNumber: '00001051', Subject: 'Machine leaks', AccountId: pia, ContactId: piaContact })
  put(prod, 'Case', 52, { CaseNumber: '00001052', Subject: 'Still leaks', AccountId: pia, ContactId: piaContact, ParentId: first })

  put(prod, 'Invoice__c', 1, { Name: 'One', Account__c: mill, Number__c: 'INV-1', Total__c: 10 })
  put(prod, 'Invoice__c', 2, { Name: 'Two', Account__c: harbor, Number__c: 'INV-2', Total__c: 20 })
  put(uat, 'Invoice__c', 7, { Name: 'One', Account__c: mill, Number__c: 'INV-1', Total__c: 10 })

  // Fields and objects only one of them has, and an Id that means something else
  // in the sandbox.
  prod.objects.Invoice__c.fields.push(field('Old_Code__c string'))
  prod.objects.Invoice__c.records[0].Old_Code__c = 'X'
  prod.objects.Visit__c = object('a02', 'Visit__c', ['Name string', 'Account__c >Account'])
  put(prod, 'Visit__c', 1, { Name: 'First visit', Account__c: harbor })
  uat.objects.Audit__c = object('a02', 'Audit__c', ['Name string'])

  return { 'ann@acme.example': prod, 'ann@acme.example.uat': uat }
}
