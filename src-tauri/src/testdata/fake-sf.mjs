// A pretend Salesforce CLI with two pretend orgs behind it, for `orgcopy_e2e.rs`.
// It answers the calls a copy makes, from orgs kept in a JSON file, and refuses
// what Salesforce refuses: missing required fields, lookups to records that
// aren't there, second records with a unique value, inactive owners, prices
// without a standard price, fields that can't be set.
//
//   node fake-sf.mjs <folder> api request rest <path> --method POST --body @file --target-org <username> --json
//
// The orgs start as `pretend-orgs.mjs` says and live in <folder>/orgs.json.

import fs from 'node:fs'
import path from 'node:path'
import { orgs } from './pretend-orgs.mjs'

const [folder, ...argv] = process.argv.slice(2)
const FILE = path.join(folder, 'orgs.json')
const LOCK = path.join(folder, 'lock')
// Small, so that following pages is tried too.
const PAGE = 4
// Unfinished queries a person can have before the oldest is let go.
const CURSORS = 10

const flag = (name) => {
  const i = argv.indexOf(name)
  return i < 0 ? undefined : argv[i + 1]
}

// ---- The orgs, one process at a time ----

function locked(work) {
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(LOCK)
      break
    } catch (e) {
      if (i > 2000) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
  }
  try {
    const all = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : orgs()
    const out = work(all)
    // In one go: the tests read it at any time.
    fs.writeFileSync(`${FILE}.new`, JSON.stringify(all))
    fs.renameSync(`${FILE}.new`, FILE)
    return out
  } finally {
    fs.rmdirSync(LOCK)
  }
}

class Refused extends Error {
  constructor(code, message, http = 400) {
    super(message)
    this.code = code
    this.http = http
  }
}

const k15 = (id) => String(id).slice(0, 15)
const fieldOf = (def, name) =>
  def.fields.find((f) => f.name.toLowerCase() === name.toLowerCase())

function byId(org, id) {
  const def = Object.values(org.objects).find((o) => o.prefix === String(id).slice(0, 3))
  if (!def) return undefined
  const rec = def.records.find((r) => k15(r.Id) === k15(id))
  return rec && { def, rec }
}

// ---- SOQL, as much of it as a copy writes ----

function tokens(text) {
  const out = []
  const re = /\s*('(?:\\.|[^'\\])*'|[A-Za-z_][\w.]*|-?\d[\w:.+-]*|<=|>=|!=|[(),=<>])/gy
  let at = 0
  while (at < text.trimEnd().length) {
    re.lastIndex = at
    const m = re.exec(text)
    if (!m) throw new Refused('MALFORMED_QUERY', `unexpected token at ${text.slice(at, at + 20)}`)
    out.push(m[1])
    at = re.lastIndex
  }
  return out
}

const unquote = (s) =>
  s.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' })[c] ?? c)

function literal(t) {
  if (t.startsWith("'")) return unquote(t)
  if (/^(true|false)$/i.test(t)) return t.toLowerCase() === 'true'
  if (/^null$/i.test(t)) return null
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  throw new Refused('MALFORMED_QUERY', `unexpected token: ${t}`)
}

function value(org, def, rec, name) {
  const [head, ...rest] = name.split('.')
  if (rest.length) {
    const f = fieldOf(def, head.endsWith('__r') ? head.replace(/__r$/, '__c') : `${head}Id`)
    if (!f) throw new Refused('INVALID_FIELD', `Didn't understand relationship '${head}'`)
    const to = byId(org, rec[f.name])
    return to ? value(org, to.def, to.rec, rest.join('.')) : null
  }
  const f = fieldOf(def, head)
  if (!f) {
    throw new Refused(
      'INVALID_FIELD',
      `No such column '${head}' on entity '${def.name}'. If you are attempting to use a custom field, be sure to append the '__c' after the custom field name.`,
    )
  }
  return rec[f.name] ?? (f.type === 'boolean' ? false : null)
}

const like = (pattern) => {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\') re += pattern[++i].replace(/\W/g, '\\$&')
    else re += c === '%' ? '.*' : c === '_' ? '.' : c.replace(/\W/g, '\\$&')
  }
  return new RegExp(`^${re}$`, 'is')
}

const equal = (f, a, b) =>
  a !== null && b !== null && (f === 'id' || f === 'reference')
    ? k15(a) === k15(b)
    : typeof a === 'string' && typeof b === 'string'
      ? a.toLowerCase() === b.toLowerCase()
      : a === b

function where(org, def, list) {
  let i = 0
  const word = (w) => list[i]?.toUpperCase() === w
  const expect = (w) => {
    if (!word(w)) throw new Refused('MALFORMED_QUERY', `expecting ${w}, found '${list[i]}'`)
    i++
  }
  const either = () => {
    let left = both()
    while (word('OR')) {
      i++
      const [a, b] = [left, both()]
      left = (r) => a(r) || b(r)
    }
    return left
  }
  const both = () => {
    let left = one()
    while (word('AND')) {
      i++
      const [a, b] = [left, one()]
      left = (r) => a(r) && b(r)
    }
    return left
  }
  const one = () => {
    if (word('(')) {
      i++
      const inside = either()
      expect(')')
      return inside
    }
    const name = list[i++]
    const read = (r) => value(org, def, r, name)
    read({})
    const kind = name.includes('.') ? 'string' : fieldOf(def, name).type
    const op = list[i++]?.toUpperCase()
    if (op === 'IN') {
      expect('(')
      const values = []
      while (!word(')')) {
        values.push(literal(list[i++]))
        if (word(',')) i++
      }
      i++
      return (r) => values.some((v) => equal(kind, read(r), v))
    }
    if (op === 'LIKE') {
      // The pattern keeps its backslashes: they escape % and _ there.
      const re = like(list[i++].slice(1, -1).replace(/\\'/g, "'"))
      return (r) => re.test(read(r) ?? '')
    }
    const v = literal(list[i++])
    if (op === '=') return (r) => equal(kind, read(r), v)
    if (op === '!=') return (r) => !equal(kind, read(r), v)
    if (op === '>') return (r) => read(r) > v
    throw new Refused('MALFORMED_QUERY', `unexpected operator: ${op}`)
  }
  const test = either()
  if (i < list.length) throw new Refused('MALFORMED_QUERY', `unexpected token: ${list[i]}`)
  return test
}

function select(org, soql) {
  const m = soql.match(
    /^\s*SELECT\s+(.+?)\s+FROM\s+(\w+)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER BY\s+(\w+)\s+DESC)?(?:\s+LIMIT\s+(\d+))?\s*$/is,
  )
  if (!m) throw new Refused('MALFORMED_QUERY', `unexpected query: ${soql}`)
  const [, what, object, cond, order, limit] = m
  const def = org.objects[object]
  if (!def) {
    throw new Refused('INVALID_TYPE', `sObject type '${object}' is not supported.`)
  }
  const test = cond ? where(org, def, tokens(cond)) : () => true
  let recs = def.records.filter((r) => !r.IsDeleted && test(r))
  if (order) recs.sort((a, b) => (a[order] < b[order] ? 1 : -1))
  if (limit) recs = recs.slice(0, Number(limit))
  if (/^COUNT\(\)$/i.test(what)) return { count: recs.length }
  const names = what.split(',').map((s) => s.trim())
  for (const n of names) value(org, def, {}, n)
  return {
    recs: recs.map((r) => ({
      attributes: { type: object, url: `/services/data/v66.0/sobjects/${object}/${r.Id}` },
      ...Object.fromEntries(names.map((n) => [n, value(org, def, r, n)])),
    })),
  }
}

// ---- Writing ----

const required = (f) => !f.nillable && f.createable && !f.defaultedOnCreate
const statusCode = (org, name) => {
  const s = org.objects.OrderStatus.records.find((r) => r.ApiName === name)
  if (!s) throw new Refused('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST', `Status: bad value for restricted picklist field: ${name}`)
  return s.StatusCode
}
const now = () => new Date().toISOString().replace('Z', '+0000')
const error = (e) => ({
  success: false,
  errors: [{ statusCode: e.code, message: e.message, fields: [] }],
})

function check(org, def, before, sent, creating) {
  const rec = { ...before }
  for (const [name, v] of Object.entries(sent)) {
    if (name === 'attributes' || name === 'id') continue
    const f = fieldOf(def, name)
    if (!f) {
      // Salesforce refuses the whole request for these.
      const e = new Refused('INVALID_FIELD', `No such column '${name}' on sobject of type ${def.name}`)
      e.whole = true
      throw e
    }
    if (creating ? !f.createable : !f.updateable) {
      throw new Refused(
        'INVALID_FIELD_FOR_INSERT_UPDATE',
        `Unable to create/update fields: ${name}. Please check the security settings of this field.`,
      )
    }
    if (f.type === 'reference' && v !== null) {
      const to = byId(org, v)
      if (!to || !f.referenceTo.includes(to.def.name)) {
        throw new Refused('INVALID_CROSS_REFERENCE_KEY', `invalid cross reference id: ${name} ${v}`)
      }
      if (name === 'OwnerId' && to.rec.IsActive === false) {
        throw new Refused(
          'INACTIVE_OWNER_OR_USER',
          'operation performed with inactive user as owner of record',
        )
      }
      if (def.name === to.def.name && creating === false && k15(v) === k15(before.Id)) {
        throw new Refused('CIRCULAR_DEPENDENCY', 'a record cannot point to itself')
      }
    }
    if (f.unique && v !== null) {
      const same = def.records.find((r) => equal(f.type, r[name] ?? null, v) && r.Id !== before.Id)
      if (same) {
        throw new Refused(
          'DUPLICATE_VALUE',
          `duplicate value found: ${name} duplicates value on record with id: ${k15(same.Id)}`,
        )
      }
    }
    rec[name] = v
  }
  // What an admin of the org doesn't allow.
  const rule = org.rules.find((r) => r.object === def.name && rec[r.field] === r.value)
  if (rule) throw new Refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', rule.message)
  const empty = def.fields.filter((f) => (creating ? required(f) : !f.nillable && f.name in sent))
  const none = empty.filter((f) => rec[f.name] === undefined || rec[f.name] === null)
  if (none.length) {
    throw new Refused(
      'REQUIRED_FIELD_MISSING',
      `Required fields are missing: [${none.map((f) => f.name).join(', ')}]`,
    )
  }
  // One that follows the standard price takes no other, seen on a real org.
  if (def.name === 'PricebookEntry' && rec.UseStandardPrice) {
    const standard = def.records.find((r) => k15(r.Product2Id) === k15(rec.Product2Id) && isStandard(org, r))
    if (standard && standard.UnitPrice !== rec.UnitPrice) {
      throw new Refused('FIELD_INTEGRITY_EXCEPTION', 'field integrity exception')
    }
  }
  return rec
}

const isStandard = (org, entry) => get(org, 'Pricebook2', entry.Pricebook2Id).IsStandard === true
const get = (org, object, id) => org.objects[object].records.find((r) => k15(r.Id) === k15(id))
const newId = (org, def) => {
  org.last += 1
  return `${def.prefix}${org.key}${String(org.last).padStart(10, '0')}AAA`
}

function add(org, def, rec) {
  const full = { Id: newId(org, def), CreatedDate: now(), OwnerId: org.me, ...rec }
  if (!fieldOf(def, 'OwnerId')) delete full.OwnerId
  def.records.push(full)
  return full
}

function insert(org, sent) {
  const def = org.objects[sent.attributes.type]
  const rec = check(org, def, {}, sent, true)
  const book = (id) => get(org, 'Pricebook2', id)
  switch (def.name) {
    case 'Account': {
      const person = get(org, 'RecordType', rec.RecordTypeId ?? '')?.IsPersonType === true
      const personal = ['FirstName', 'LastName', 'PersonEmail'].filter((n) => rec[n] !== undefined)
      if (person ? rec.Name !== undefined : personal.length > 0) {
        throw new Refused(
          'INVALID_FIELD_FOR_INSERT_UPDATE',
          `Account: bad field names on insert/update call: ${person ? 'Name' : personal.join(', ')}`,
        )
      }
      if (!person && !rec.Name) {
        throw new Refused('REQUIRED_FIELD_MISSING', 'Required fields are missing: [Name]')
      }
      if (person) {
        rec.Name = `${rec.FirstName ?? ''} ${rec.LastName}`.trim()
        rec.IsPersonAccount = true
        const made = add(org, def, rec)
        const contact = add(org, org.objects.Contact, {
          LastName: rec.LastName,
          FirstName: rec.FirstName,
          Name: rec.Name,
          Email: rec.PersonEmail ?? null,
          AccountId: made.Id,
          IsPersonAccount: true,
        })
        made.PersonContactId = contact.Id
        return made.Id
      }
      rec.IsPersonAccount = false
      break
    }
    case 'Contact': {
      if (rec.AccountId && get(org, 'Account', rec.AccountId).IsPersonAccount) {
        throw new Refused(
          'INVALID_CROSS_REFERENCE_KEY',
          'a contact cannot belong to a person account',
        )
      }
      rec.Name = `${rec.FirstName ?? ''} ${rec.LastName}`.trim()
      rec.IsPersonAccount = false
      const made = add(org, def, rec)
      if (rec.AccountId) {
        add(org, org.objects.AccountContactRelation, {
          AccountId: rec.AccountId,
          ContactId: made.Id,
          IsDirect: true,
        })
      }
      return made.Id
    }
    case 'AccountContactRelation': {
      const same = def.records.find(
        (r) => k15(r.AccountId) === k15(rec.AccountId) && k15(r.ContactId) === k15(rec.ContactId),
      )
      if (same) {
        throw new Refused(
          'DUPLICATE_VALUE',
          'There is already a relationship between this contact and account',
        )
      }
      rec.IsDirect = false
      break
    }
    case 'PricebookEntry': {
      const same = def.records.filter((r) => k15(r.Product2Id) === k15(rec.Product2Id))
      if (same.some((r) => k15(r.Pricebook2Id) === k15(rec.Pricebook2Id))) {
        throw new Refused('DUPLICATE_VALUE', 'This price definition already exists in this price book')
      }
      if (!book(rec.Pricebook2Id).IsStandard && !same.some((r) => book(r.Pricebook2Id).IsStandard)) {
        throw new Refused(
          'STANDARD_PRICE_NOT_DEFINED',
          'Before creating a custom price, create a standard price.',
        )
      }
      break
    }
    case 'OpportunityLineItem': {
      if (rec.UnitPrice !== undefined && rec.TotalPrice !== undefined) {
        throw new Refused('INVALID_FIELD_FOR_INSERT_UPDATE', 'specify a unit price or a total, not both')
      }
      const entry = get(org, 'PricebookEntry', rec.PricebookEntryId)
      const opp = get(org, 'Opportunity', rec.OpportunityId)
      if (k15(opp.Pricebook2Id ?? '') !== k15(entry.Pricebook2Id)) {
        throw new Refused(
          'FIELD_INTEGRITY_EXCEPTION',
          'pricebook entry is in a different pricebook than the one assigned to the opportunity',
        )
      }
      rec.TotalPrice = rec.UnitPrice * rec.Quantity
      rec.Product2Id = entry.Product2Id
      break
    }
    case 'Order': {
      rec.StatusCode = statusCode(org, rec.Status)
      if (rec.StatusCode !== 'Draft') {
        throw new Refused('FAILED_ACTIVATION', 'Choose a valid order status and save your changes.')
      }
      break
    }
    case 'OrderItem': {
      if (get(org, 'Order', rec.OrderId).StatusCode !== 'Draft') {
        throw new Refused('FAILED_ACTIVATION', "An activated order's products can't be added to.")
      }
      break
    }
  }
  return add(org, def, rec).Id
}

function update(org, sent) {
  const found = byId(org, sent.id)
  if (!found) throw new Refused('ENTITY_IS_DELETED', 'entity is deleted')
  const { def, rec } = found
  Object.assign(rec, check(org, def, rec, sent, false))
  if (def.name === 'Order') rec.StatusCode = statusCode(org, rec.Status)
  if (def.name === 'PricebookEntry' && isStandard(org, rec)) {
    for (const r of def.records) {
      if (r.UseStandardPrice && k15(r.Product2Id) === k15(rec.Product2Id)) r.UnitPrice = rec.UnitPrice
    }
  }
  return rec.Id
}

// ---- The REST API ----

function rest(org, method, url, body) {
  const [where, query] = url.replace(/^\/?(services\/data\/?)?/, '').split('?')
  const parts = where.split('/').filter(Boolean)
  if (!parts.length) return [{ label: "Winter '27", url: '/services/data/v66.0', version: '66.0' }]
  const [version, ...at] = parts
  const what = at.join('/')
  if (what === 'composite/batch') {
    if (body.batchRequests.length > 25) throw new Refused('LIMIT_EXCEEDED', 'too many requests')
    const results = body.batchRequests.map((r) => {
      try {
        // A batch reads records, counts, limits and one object's fields. The list
        // of objects and other composite calls have to go on their own.
        if (!/^\/?v[\d.]+\/(limits$|query[/?]|sobjects\/\w+)/.test(r.url)) {
          throw new Refused('INVALID_BATCH_REQUEST', 'Cannot access this resource in a batch request')
        }
        return { statusCode: 200, result: rest(org, r.method, r.url, undefined) }
      } catch (e) {
        if (!(e instanceof Refused)) throw e
        return { statusCode: e.http, result: [{ errorCode: e.code, message: e.message }] }
      }
    })
    return { hasErrors: results.some((r) => r.statusCode !== 200), results }
  }
  if (what === 'sobjects') {
    return {
      sobjects: Object.values(org.objects).map((o) => ({
        name: o.name,
        label: o.label,
        keyPrefix: o.prefix,
        createable: o.createable,
        queryable: true,
        custom: o.name.endsWith('__c'),
      })),
    }
  }
  if (what === 'limits') return { DataStorageMB: { Max: 200, Remaining: org.free } }
  if (at[0] === 'sobjects' && at[2] === 'describe') {
    const { records, prefix, ...def } = org.objects[at[1]]
    return { ...def, keyPrefix: prefix, updateable: true, queryable: true, childRelationships: [] }
  }
  if (at[0] === 'query') {
    // A page's address holds the whole query, so only its number has to be kept.
    const [soql, from, cursor] = at[1]
      ? JSON.parse(Buffer.from(at[1], 'base64url').toString())
      : [new URLSearchParams(query).get('q'), 0, (org.last += 1)]
    if (from && !org.cursors.includes(cursor)) {
      throw new Refused('INVALID_QUERY_LOCATOR', 'invalid query locator')
    }
    const { count, recs } = select(org, soql)
    if (count !== undefined) return { totalSize: count, done: true, records: [] }
    const done = from + PAGE >= recs.length
    if (done) org.cursors = org.cursors.filter((c) => c !== cursor)
    else if (!from) org.cursors = [...org.cursors, cursor].slice(-CURSORS)
    const next = Buffer.from(JSON.stringify([soql, from + PAGE, cursor])).toString('base64url')
    return {
      totalSize: recs.length,
      done,
      ...(done ? {} : { nextRecordsUrl: `/services/data/${version}/query/${next}` }),
      records: recs.slice(from, from + PAGE),
    }
  }
  if (at[0] === 'composite' && at[1] === 'sobjects' && at[2] && method === 'POST') {
    const def = org.objects[at[2]]
    for (const f of body.fields) value(org, def, {}, f)
    return body.ids.map((id) => {
      const r = def.records.find((r) => k15(r.Id) === k15(id) && !r.IsDeleted)
      return r
        ? {
            attributes: { type: def.name },
            ...Object.fromEntries(body.fields.map((f) => [f, value(org, def, r, f)])),
          }
        : null
    })
  }
  if (what === 'composite/sobjects') {
    if (body.records.length > 200) throw new Refused('LIMIT_EXCEEDED', 'too many records')
    return body.records.map((r) => {
      try {
        const id = method === 'POST' ? insert(org, r) : update(org, r)
        wrote = org.slow
        return { id, success: true, errors: [] }
      } catch (e) {
        if (!(e instanceof Refused) || e.whole) throw e
        return error(e)
      }
    })
  }
  throw new Refused('NOT_FOUND', `The requested resource does not exist: ${url}`, 404)
}

// ---- The command line ----

// How long to keep quiet about records that are saved already.
let wrote = 0
const answer = locked((all) => {
  const org = all[flag('--target-org')]
  const read = (f) => fs.readFileSync(f, 'utf8')
  try {
    if (!org) throw new Refused('NamedOrgNotFoundError', 'No authorization information found.')
    if (argv[0] === 'data' && argv[1] === 'query') {
      const { recs } = select(org, flag('--query') ?? read(flag('--file')))
      return { status: 0, result: { records: recs, totalSize: recs.length, done: true } }
    }
    const body = flag('--body')
    const parsed = body && JSON.parse(body.startsWith('@') ? read(body.slice(1)) : body)
    return {
      status: 0,
      result: {
        statusCode: 200,
        headers: {},
        body: rest(org, flag('--method') ?? 'GET', argv[3], parsed),
      },
    }
  } catch (e) {
    if (!(e instanceof Refused)) throw e
    if (argv[0] === 'api') {
      return {
        status: 1,
        result: { statusCode: e.http, headers: {}, body: [{ errorCode: e.code, message: e.message }] },
      }
    }
    return { status: 1, name: e.code, message: e.message }
  }
})
if (wrote) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wrote)
process.stdout.write(JSON.stringify(answer))
process.exitCode = answer.status
