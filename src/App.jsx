import React, { useEffect, useMemo, useRef, useState } from 'react'
import seed from './seed/checklist.json'

/*
Refactor notes (per prompt)
- Deal is top record
- Template -> Template Items
- Checklist Items are instantiated per Deal from Template Items (Task rows only)
- Checklist Item can link to Deal Party and/or Financing Source
- Normalize template TRUE access columns into Stakeholder Groups (M:N)
- Evidence list (doc links) per Checklist Item
- Screens: Deal tabs (Checklist, Deal Parties, Financing Sources, Readiness)
- Checklist filters: Deal Party, Financing Source, Stakeholder Group, Status, Document Status, Data Status
*/

const APP_VERSION = 'v7.7.7'

// Demo people list for the Deal Team section (Role -> Person). In a real app, this would come from users/contacts.
const PEOPLE = [
  '— Unassigned —',
  'Hillary Shields',
  'Dustin Daugherty',
  'Jake Jacobsen',
  'Ann Burge',
  'Jordan Abboud',
  'Patrick Harmon',
  'Jason Main',
  'Shannon Foster',
]

function normalizeCategoryTitle(name) {
  const n = String(name || '').trim()
  if (/^Guarantor\s*\d+\b/i.test(n)) return 'Guarantor'
  if (/^Other\s+Financing\s+Source\s*\d+\b/i.test(n)) return 'Other Financing Source'
  return n
}

function normalizeTemplateItems(items) {
  const src = Array.isArray(items) ? items : []

  // Ensure every row has a stable isActive flag (soft delete default true)
  const seeded = src.map((it) => ({ ...it, isActive: it?.isActive ?? true }))

  // Canonical section number per normalized title (lowest sectionNo wins)
  const headers = seeded.filter((x) => x?.rowType === 'Headers' && x?.sectionNo != null && x.isActive !== false)
  const canonicalSectionByTitle = {}
  headers.forEach((h) => {
    const title = normalizeCategoryTitle(h.text)
    const sec = Number(h.sectionNo)
    if (!Number.isFinite(sec)) return
    const current = canonicalSectionByTitle[title]
    if (current == null || sec < current) canonicalSectionByTitle[title] = sec
  })

  // Remap tasks into canonical sections and drop non-canonical numbered headers
  const out = []
  const droppedSectionNos = new Set()
  headers.forEach((h) => {
    const title = normalizeCategoryTitle(h.text)
    const canonicalSec = canonicalSectionByTitle[title]
    if (Number(h.sectionNo) !== Number(canonicalSec)) droppedSectionNos.add(Number(h.sectionNo))
  })

  const taskKeySeen = new Set()
  const headerTitleSeen = new Set()
  const headerSort = Object.entries(canonicalSectionByTitle)
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map(([title]) => title)

  // Build a quick lookup: sectionNo -> normalized title
  const titleBySection = {}
  headers.forEach((h) => {
    titleBySection[Number(h.sectionNo)] = normalizeCategoryTitle(h.text)
  })

  // Add canonical headers (rename to normalized title)
  headerSort.forEach((title, idx) => {
    const canonicalSec = canonicalSectionByTitle[title]
    const original = headers.find((h) => Number(h.sectionNo) === Number(canonicalSec))
    if (!original) return
    if (headerTitleSeen.has(title.toLowerCase())) return
    headerTitleSeen.add(title.toLowerCase())
    out.push({
      ...original,
      text: title,
      sortOrder: original.sortOrder ?? idx + 1,
    })
  })

  // Add tasks (dedupe by canonical section + normalized text)
  const tasks = seeded
    .filter((x) => x?.rowType === 'Task' && x?.sectionNo != null && x.isActive !== false)
    .slice()
    .sort((a, b) => Number(a.sortOrder ?? a.rowIndex ?? 0) - Number(b.sortOrder ?? b.rowIndex ?? 0))

  const nextTaskSortBySection = {}
  tasks.forEach((t) => {
    const sec = Number(t.sectionNo)
    const title = titleBySection[sec] || ''
    const canonicalSec = canonicalSectionByTitle[title] ?? sec
    const text = String(t.text || '').trim()
    if (!text) return
    const key = `${canonicalSec}::${text.toLowerCase()}`
    if (taskKeySeen.has(key)) return
    taskKeySeen.add(key)
    nextTaskSortBySection[canonicalSec] = (nextTaskSortBySection[canonicalSec] || 0) + 1
    out.push({
      ...t,
      sectionNo: canonicalSec,
      sortOrder: t.sortOrder ?? nextTaskSortBySection[canonicalSec],
    })
  })

  // Preserve non-task/non-header rows as-is (info rows, etc.)
  seeded
    .filter((x) => x && x.rowType !== 'Headers' && x.rowType !== 'Task')
    .forEach((x) => out.push({ ...x }))

  return out
}

// v7.6 hotfix: some builds referenced this initializer but it was missing.
// Section rules are used as *template defaults* for Stakeholder Groups at the section level.
// Items can inherit these defaults unless later we add item-level overrides.
function buildInitialSectionRules(templateItems) {
  try {
    const sections = Array.from(
      new Set(
        (templateItems || [])
          .filter((t) => t?.rowType === 'Headers' && t?.sectionNo != null)
          .map((t) => String(t.sectionNo))
      )
    )

    const defaultGroups = (seed?.stakeholderGroups || []).slice(0, 3).map((g) => g.id)
    return Object.fromEntries(sections.map((s) => [s, defaultGroups]))
  } catch {
    return {}
  }
}

// Map spreadsheet section number -> the section header text (used as Party Type / Category label)
function buildSectionHeaderMap(templateItems) {
  const map = {}
  ;(templateItems || [])
    .filter((r) => r && r.rowType === 'Headers')
    .forEach((h) => {
      const key = String(h.sectionNo ?? '')
      const label = (h.text || '').trim()
      if (!key) return
      if (!label) return
      // First header wins for a section number
      if (!map[key]) map[key] = label
    })
  return map
}

// Categories that are not true task groups (they represent deal fields, role masters, distribution lists, etc.)
const EXCLUDED_TASK_LIBRARY_CATEGORIES = new Set([
  'overall',
  'roles',
  'pre-checklist setup',
  'checklist distribution list - role',
  'additional distribution list contacts - role',
])

function excludedSectionNos(templateItems) {
  const set = new Set()
  ;(templateItems || []).forEach((x) => {
    if (!(x?.rowType === 'Headers' && x?.sectionNo != null && x.isActive !== false)) return
    const title = String(normalizeCategoryTitle(x.text) || '').trim().toLowerCase()
    if (EXCLUDED_TASK_LIBRARY_CATEGORIES.has(title)) set.add(Number(x.sectionNo))
  })
  return set
}

function extractRoleOptions(templateItems) {
  // Roles are stored as Info rows under the "Roles" header section.
  const header = (templateItems || []).find(
    (r) => r?.rowType === 'Headers' && r?.isActive !== false && String(r.text || '').trim().toLowerCase() === 'roles'
  )
  if (!header) return ['Closing Manager']
  const sec = Number(header.sectionNo)
  const list = (templateItems || [])
    .filter((r) => r?.rowType === 'Info' && r?.isActive !== false && Number(r.sectionNo) === sec)
    .map((r) => String(r.text || '').trim())
    .filter(Boolean)
  // Unique, preserve order
  const seen = new Set()
  return list.filter((r) => {
    const k = r.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

function buildDealFieldDescriptors(templateItems) {
  // Deal "Overall" fields are stored as Info rows under the "Overall" header section.
  const header = (templateItems || []).find(
    (r) => r?.rowType === 'Headers' && r?.isActive !== false && String(r.text || '').trim().toLowerCase() === 'overall'
  )
  if (!header) return []
  const sec = Number(header.sectionNo)
  const rows = (templateItems || [])
    .filter((r) => r?.rowType === 'Info' && r?.isActive !== false && Number(r.sectionNo) === sec)
    .slice()
    .sort((a, b) => Number(a.rowIndex ?? 0) - Number(b.rowIndex ?? 0))

  // Split "fields" vs "help/links" using simple text rules.
  const isHelp = (t) => {
    const s = String(t || '').toLowerCase()
    return s.includes('click here') || s.includes('see documents') || s.includes('oversized files')
  }

  const fields = []
  const links = []

  rows.forEach((r) => {
    const raw = String(r.text || '').trim()
    if (!raw) return
    const label = raw.replace(/:\s*$/, '').trim()
    const placeholder = String(r.context || '').trim() || String(r.notes || '').trim() || ''

    if (isHelp(raw)) {
      links.push({ label, text: raw, placeholder })
      return
    }

    // Heuristic field typing
    const lower = label.toLowerCase()
    let type = 'text'
    let options = null

    if (lower.includes('date')) type = 'date'
    else if (lower.startsWith('# of') || lower.includes('# of')) type = 'number'
    else if (placeholder.toLowerCase() === 'yes/no' || lower.startsWith('is ') || label.endsWith('?')) {
      type = 'yesno'
    }

    if (placeholder.toLowerCase().includes('new/rehab/mixed') || lower.includes('construction type')) {
      type = 'picklist'
      options = ['New', 'Rehab', 'Mixed']
    }
    if (lower.includes('overall status')) {
      type = 'picklist'
      options = ['In Progress', 'Not Started', 'Complete', 'On Hold']
    }

    const key = `deal_${(r.subSection || String(r.rowIndex || '')).toString().replace(/\s+/g, '_')}`
    fields.push({ key, label, type, placeholder, options })
  })

  return { fields, links }
}

function Badge({ tone = 'neutral', children, title }) {
  return (
    <span className={`badge badge-${tone}`} title={title || ''}>
      {children}
    </span>
  )
}

function Pill({ tone = 'neutral', children }) {
  return <span className={`pill pill-${tone}`}>{children}</span>
}

function TopBar({ role, setRole, roleOptions, breadcrumbs, onHome }) {
  return (
    <div className="topbar">
      <div className="brand" onClick={onHome} role="button" tabIndex={0}>
        <div className="brand-title">Acquisition-to-Close</div>
        <div className="brand-sub">Clickable mockup (D365-like) • {APP_VERSION}</div>
      </div>

      <div className="crumbs">
        {breadcrumbs.map((b, i) => (
          <span key={i} className="crumb">
            {b}
            {i < breadcrumbs.length - 1 ? <span className="sep">›</span> : null}
          </span>
        ))}
      </div>

      <div className="top-actions">
        <div className="role">
          <div className="muted small">Act as</div>
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            {(roleOptions || []).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  )
}

function LeftNav({ page, setPage, dealLoaded }) {
  const link = (id, label, disabled) => (
    <button
      key={id}
      className={`navlink ${page === id ? 'active' : ''}`}
      onClick={() => !disabled && setPage(id)}
      disabled={disabled}
    >
      {label}
    </button>
  )

  return (
    <div className="leftnav">
      <div className="navsection">
        <div className="navtitle">Deals</div>
        {link('deals', 'Deals')}
        {link('deal', 'Deal', !dealLoaded)}
      </div>

      <div className="navsection">
        <div className="navtitle">Admin</div>
        {link('taskLibrary', 'Task Library')}
      </div>
    </div>
  )
}

/* ---------- data helpers ---------- */

function uniq(arr) {
  return Array.from(new Set(arr.filter(Boolean)))
}

function computeReadiness(items) {
  const taskItems = items
  const need = taskItems.filter((i) => i.status === 'Need')
  const post = taskItems.filter((i) => i.status === 'Post Closing')
  const blockers = taskItems.filter((i) => {
    const wf = i.workflowState || ''
    const hasReject = (i.reviewOutcomes || []).some((o) => o.outcome === 'Reject')
    const hasQ = (i.reviewOutcomes || []).some((o) => o.outcome === 'Questions')
    return wf === 'Revision Requested' || hasReject || hasQ
  })
  const externalPending = taskItems.filter((i) => (i.workflowState || '') === 'Requested' && (i.evidence || []).length === 0)
  const expiringSoon = taskItems.filter((i) => Number.isFinite(Number(i.daysToExp)) && Number(i.daysToExp) <= 30)

  return {
    needCount: need.length,
    postCount: post.length,
    blockers,
    externalPending,
    expiringSoon,
  }
}

function toDocStatus(item) {
  // ASSUMPTION: doc status is separate from checklist status
  if (item.documentStatus) return item.documentStatus
  if ((item.evidence || []).length > 0) return 'Received'
  if ((item.workflowState || '') === 'Requested') return 'Requested'
  return 'Missing'
}

/* ---------- pages ---------- */

function DealsPage({ deal, onOpenDeal }) {
  return (
    <div className="page">
      <div className="card">
        <div className="row between">
          <div>
            <div className="title">{deal.name}</div>
            <div className="muted small">Property: {deal.property}</div>
          </div>
          <button className="primary" onClick={onOpenDeal}>
            Open Deal
          </button>
        </div>
      </div>
    </div>
  )
}

function DealPage({
  deal,
  template,
  templateAppliedAt,
  demoNotes,
  dealTab,
  setDealTab,
  dealFieldsBundle,
  dealInfo,
  setDealInfo,
  roleOptions,
  dealTeam,
  setDealTeam,
  checklistItems,
  setChecklistItems,
  dealParties,
  setDealParties,
  financingSources,
  setFinancingSources,
  stakeholderGroups,
  onOpenItem,
  presetChecklistFilter,
  setPresetChecklistFilter,
  sectionHeaderMap,
}) {
  const tabs = [
    { id: 'info', label: 'Deal Info' },
    { id: 'checklist', label: 'Checklist' },
    { id: 'parties', label: 'Deal Parties' },
    { id: 'financing', label: 'Financing Sources' },
    { id: 'readiness', label: 'Readiness' },
  ]

  // Deal title should be derived from Deal Info fields: Fund Name + Property Address.
  const dealTitle = useMemo(() => {
    const fields = dealFieldsBundle?.fields || []
    const fundKey = fields.find((f) => String(f.label || '').toLowerCase().trim() === 'fund name')?.key
    const addrKey = fields.find((f) => String(f.label || '').toLowerCase().includes('property address'))?.key
    const fund = String((fundKey ? dealInfo?.[fundKey] : '') || '').trim()
    const addr = String((addrKey ? dealInfo?.[addrKey] : '') || '').trim()

    const left = fund || '(Fund Name)'
    const right = addr || '(Property Address)'
    return `${left} - ${right}`
  }, [dealFieldsBundle, dealInfo])

  return (
    <div className="page">
      <div className="pagehead">
        <div className="h1">{dealTitle}</div>
        <div className="muted small">
          Template applied: <b>{template?.name || '—'}</b> • {templateAppliedAt || 'Not applied yet'}
        </div>
      </div>


      <div className="card mt">
        <div className="tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              className={`tab ${dealTab === t.id ? 'active' : ''}`}
              onClick={() => setDealTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="mt">
          {dealTab === 'info' ? (
            <DealInfoTab
              deal={deal}
              bundle={dealFieldsBundle}
              dealInfo={dealInfo}
              setDealInfo={setDealInfo}
              roleOptions={roleOptions}
              dealTeam={dealTeam}
              setDealTeam={setDealTeam}
            />
          ) : dealTab === 'checklist' ? (
            <ChecklistGrid
              items={checklistItems}
              setItems={setChecklistItems}
              dealParties={dealParties}
              financingSources={financingSources}
              stakeholderGroups={stakeholderGroups}
              sectionHeaderMap={sectionHeaderMap}
              preset={presetChecklistFilter}
              clearPreset={() => setPresetChecklistFilter(null)}
              onOpenItem={onOpenItem}
            />
          ) : dealTab === 'parties' ? (
            <DealPartiesTab parties={dealParties} setParties={setDealParties} />
          ) : dealTab === 'financing' ? (
            <FinancingSourcesTab sources={financingSources} setSources={setFinancingSources} />
          ) : (
            <ReadinessTab
              items={checklistItems}
              onJump={(preset) => {
                setPresetChecklistFilter(preset)
                setDealTab('checklist')
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function DealInfoTab({ deal, bundle, dealInfo, setDealInfo, roleOptions, dealTeam, setDealTeam }) {
  const fields = bundle?.fields || []
  const links = bundle?.links || []

  function setField(key, value) {
    setDealInfo((prev) => ({ ...(prev || {}), [key]: value }))
  }

  function setRolePerson(role, person) {
    setDealTeam((prev) => ({ ...(prev || {}), [role]: person }))
  }

  return (
    <div className="split2">
      <div className="split-left">
        <div className="card">
          <div className="row between">
            <div className="title">Deal info</div>
            <span className="pill">Fields</span>
          </div>

          <div className="mt" style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 10 }}>
            {fields.map((f) => (
              <React.Fragment key={f.key}>
                <div className="muted small" style={{ paddingTop: 8 }}>{f.label}</div>
                <div>
                  {f.type === 'date' ? (
                    <input className="input" type="date" value={dealInfo?.[f.key] || ''} onChange={(e) => setField(f.key, e.target.value)} />
                  ) : f.type === 'number' ? (
                    <input className="input" type="number" value={dealInfo?.[f.key] || ''} placeholder={f.placeholder || ''} onChange={(e) => setField(f.key, e.target.value)} />
                  ) : f.type === 'yesno' ? (
                    <select className="input" value={dealInfo?.[f.key] || ''} onChange={(e) => setField(f.key, e.target.value)}>
                      <option value="">—</option>
                      <option value="Yes">Yes</option>
                      <option value="No">No</option>
                    </select>
                  ) : f.type === 'picklist' ? (
                    <select className="input" value={dealInfo?.[f.key] || ''} onChange={(e) => setField(f.key, e.target.value)}>
                      <option value="">—</option>
                      {(f.options || []).map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  ) : f.label.toLowerCase().includes('internal comments') ? (
                    <textarea className="input" rows={3} value={dealInfo?.[f.key] || ''} placeholder={f.placeholder || ''} onChange={(e) => setField(f.key, e.target.value)} />
                  ) : (
                    <input className="input" value={dealInfo?.[f.key] || ''} placeholder={f.placeholder || ''} onChange={(e) => setField(f.key, e.target.value)} />
                  )}
                </div>
              </React.Fragment>
            ))}
          </div>
        </div>

        {links.length ? (
          <div className="card mt">
            <div className="title">Links & notes</div>
            <div className="mt">
              {links.map((l, idx) => (
                <div key={idx} className="listitem">
                  <div className="small" style={{ fontWeight: 700 }}>{l.label}</div>
                  <div className="muted small">{l.text}</div>
                  {l.placeholder ? <div className="muted small">{l.placeholder}</div> : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div className="split-right">
        <div className="card">
          <div className="row between">
            <div>
              <div className="title">Deal team</div>
              <div className="muted small">Assign people to roles for this deal (used for default task assignment later).</div>
            </div>
          </div>

          <div className="mt" style={{ overflowX: 'hidden' }}>
            <table className="table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>Role</th>
                  <th style={{ width: 260 }}>Person</th>
                </tr>
              </thead>
              <tbody>
                {(roleOptions || []).map((r) => (
                  <tr key={r}>
                    <td>{r}</td>
                    <td>
                      <select className="input" value={dealTeam?.[r] || PEOPLE[0]} onChange={(e) => setRolePerson(r, e.target.value)}>
                        {PEOPLE.map((p) => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  )
}

function ReadinessTab({ items, onJump }) {
  const rollups = useMemo(() => computeReadiness(items), [items])

  return (
    <div className="split2">
      <div className="split-left">
      <div className="row gap">
        <div className="kpi">
          <div className="kpinum">{rollups.needCount}</div>
          <div className="kpilabel">Need</div>
          <div className="row mt">
            <button className="primary" onClick={() => onJump({ view: 'need' })}>
              View
            </button>
          </div>
        </div>

        <div className="kpi">
          <div className="kpinum">{rollups.blockers.length}</div>
          <div className="kpilabel">Blockers</div>
          <div className="row mt">
            <button className="primary" onClick={() => onJump({ view: 'blockers' })}>
              View
            </button>
          </div>
        </div>

        <div className="kpi">
          <div className="kpinum">{rollups.externalPending.length}</div>
          <div className="kpilabel">External pending</div>
          <div className="row mt">
            <button className="primary" onClick={() => onJump({ view: 'external' })}>
              View
            </button>
          </div>
        </div>

        <div className="kpi">
          <div className="kpinum">{rollups.expiringSoon.length}</div>
          <div className="kpilabel">Expiring soon (&le;30d)</div>
          <div className="row mt">
            <button className="primary" onClick={() => onJump({ view: 'expiring' })}>
              View
            </button>
          </div>
        </div>
      </div>

      <div className="row gap mt" style={{ flexWrap: 'wrap' }}>
        <div className="card" style={{ flex: 1 }}>
          <div className="row between">
            <div className="title">External pending</div>
            <Pill tone="warn">{rollups.externalPending.length}</Pill>
          </div>
          <div className="small muted mt">Requested + no evidence linked (ASSUMPTION)</div>
          <div className="mt">
            {rollups.externalPending.slice(0, 8).map((i) => (
              <div key={i.id} className="listitem">
                <div className="small">{i.text}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="card" style={{ flex: 1 }}>
          <div className="row between">
            <div className="title">Blockers</div>
            <Pill tone="bad">{rollups.blockers.length}</Pill>
          </div>
          <div className="small muted mt">Revision Requested, Questions, or Reject outcomes (ASSUMPTION)</div>
          <div className="mt">
            {rollups.blockers.slice(0, 8).map((i) => (
              <div key={i.id} className="listitem">
                <div className="small">{i.text}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
    </div>
  )
}

function DealPartiesTab({ parties, setParties }) {
  const [name, setName] = useState('')
  const [type, setType] = useState('Developer')

  function add() {
    if (!name.trim()) return
    setParties((p) => [...p, { id: `dp_${Date.now()}`, type, name: name.trim() }])
    setName('')
  }

  return (
    <div>
      <div className="row between">
        <div>
          <div className="title">Deal Parties</div>
          <div className="muted small">ASSUMPTION: parties are managed on the Deal.</div>
        </div>
      </div>

      <div className="row gap mt">
        <input placeholder="Party name" value={name} onChange={(e) => setName(e.target.value)} />
        <select value={type} onChange={(e) => setType(e.target.value)}>
          {['LP', 'GP/MM', 'Co-GP/MM', 'Owner of GP', 'Developer', 'Guarantor', 'Property Manager', 'Third Party Reviewer'].map(
            (t) => (
              <option key={t} value={t}>
                {t}
              </option>
            )
          )}
        </select>
        <button className="primary" onClick={add}>
          Add
        </button>
      </div>

      <div className="tablewrap mt">
        <div className="table">
          <div className="tr th" style={{ gridTemplateColumns: '420px 240px' }}>
            <div className="td td-text">Name</div>
            <div className="td td-asg">Type</div>
          </div>
          {parties.map((p) => (
            <div key={p.id} className="tr" style={{ gridTemplateColumns: '420px 240px' }}>
              <div className="td td-text">{p.name}</div>
              <div className="td td-asg">{p.type}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function FinancingSourcesTab({ sources, setSources }) {
  const [name, setName] = useState('')
  const [type, setType] = useState('Debt')

  function add() {
    if (!name.trim()) return
    setSources((s) => [...s, { id: `fs_${Date.now()}`, type, name: name.trim() }])
    setName('')
  }

  return (
    <div>
      <div className="row between">
        <div>
          <div className="title">Financing Sources</div>
          <div className="muted small">ASSUMPTION: financing sources are managed on the Deal.</div>
        </div>
      </div>

      <div className="row gap mt">
        <input placeholder="Source name" value={name} onChange={(e) => setName(e.target.value)} />
        <select value={type} onChange={(e) => setType(e.target.value)}>
          {['Debt', 'Equity', 'Mezzanine', 'Bridge'].map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button className="primary" onClick={add}>
          Add
        </button>
      </div>

      <div className="tablewrap mt">
        <div className="table">
          <div className="tr th" style={{ gridTemplateColumns: '420px 240px' }}>
            <div className="td td-text">Name</div>
            <div className="td td-asg">Type</div>
          </div>
          {sources.map((s) => (
            <div key={s.id} className="tr" style={{ gridTemplateColumns: '520px 200px' }}>
              <div className="td td-text">{s.name}</div>
              <div className="td td-asg">{s.type}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function ChecklistGrid({
  items,
  setItems,
  dealParties,
  financingSources,
  stakeholderGroups,
  sectionHeaderMap,
  preset,
  clearPreset,
  onOpenItem,
}) {
  const [search, setSearch] = useState('')
  const [partyFilter, setPartyFilter] = useState('All')
  const [finFilter, setFinFilter] = useState('All')
  const [sgFilter, setSgFilter] = useState('All')
  const [statusFilter, setStatusFilter] = useState('All')
  const [docFilter, setDocFilter] = useState('All')
  const [dataFilter, setDataFilter] = useState('All')
  const [viewMode, setViewMode] = useState('Open') // Open | All
  const [showMapping, setShowMapping] = useState(false) 
  const [showDebug, setShowDebug] = useState(false)
// show Section/Sub columns
  const [showCount, setShowCount] = useState(80)
  const [selectedId, setSelectedId] = useState(null)
  const selectedItem = useMemo(() => items.find((i) => i.id === selectedId) || null, [items, selectedId])

  // resizable columns (simple)
  const [colW, setColW] = useState({
    sec: 60,
    sub: 60,
    // Narrower defaults so key columns are visible without manual resizing.
    text: 420,
    party: 220,
    partyType: 220,
    fin: 220,
    status: 120,
    doc: 130,
    data: 120,
  })
  const dragRef = useRef({ key: null, startX: 0, startW: 0 })
  function startResize(key, e) {
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = { key, startX: e.clientX, startW: colW[key] }
    window.addEventListener('mousemove', onDrag)
    window.addEventListener('mouseup', stopDrag)
  }
  function onDrag(e) {
    const { key, startX, startW } = dragRef.current
    if (!key) return
    const dx = e.clientX - startX
    const next = Math.max(70, startW + dx)
    setColW((p) => ({ ...p, [key]: next }))
  }
  function stopDrag() {
    dragRef.current = { key: null, startX: 0, startW: 0 }
    window.removeEventListener('mousemove', onDrag)
    window.removeEventListener('mouseup', stopDrag)
  }
  const cols = showMapping
    ? ['sec', 'sub', 'text', 'party', 'partyType', 'fin', 'status', 'doc', 'data']
    : ['text', 'party', 'partyType', 'fin', 'status', 'doc', 'data']
  const gridCols = cols.map((k) => `${colW[k]}px`).join(' ')

  // Apply readiness jump presets
  useEffect(() => {
    if (!preset) return
    if (preset.view === 'external') {
      setDocFilter('Requested')
      setSearch('')
    } else if (preset.view === 'blockers') {
      setDocFilter('All')
      setSearch('')
      // filter via workflow/review outcomes in computed filter below
    } else if (preset.view === 'expiring') {
      setSearch('')
      setDocFilter('All')
    } else if (preset.view === 'need') {
      setStatusFilter('Need')
      setDocFilter('All')
    }
    setShowCount(80)
    clearPreset()
  }, [preset])

  const partyMap = useMemo(() => Object.fromEntries(dealParties.map((p) => [p.id, p])), [dealParties])
  const finMap = useMemo(() => Object.fromEntries(financingSources.map((f) => [f.id, f])), [financingSources])
  const sgMap = useMemo(() => Object.fromEntries(stakeholderGroups.map((s) => [s.id, s])), [stakeholderGroups])

  const derived = useMemo(() => {
    return items.map((i) => ({
      ...i,
      _docStatus: toDocStatus(i),
      _partyLabel: i.dealPartyId ? `${partyMap[i.dealPartyId]?.name || ''} (${partyMap[i.dealPartyId]?.type || ''})` : '(Deal-level)',
      _partyType: i.partyType || (sectionHeaderMap ? sectionHeaderMap[String(i.sectionNo ?? '')] : '') || '',
      _finName: i.financingSourceId ? finMap[i.financingSourceId]?.name || '' : '',
      _sgNames: (i.stakeholderGroupIds || []).map((id) => sgMap[id]?.name).filter(Boolean),
      _isBlocker:
        (i.workflowState || '') === 'Revision Requested' ||
        (i.reviewOutcomes || []).some((o) => o.outcome === 'Reject' || o.outcome === 'Questions'),
      _isExpiring: Number.isFinite(Number(i.daysToExp)) && Number(i.daysToExp) <= 30,
    }))
  }, [items, partyMap, finMap, sgMap])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return derived
      .filter((i) => (q ? (i.text || '').toLowerCase().includes(q) : true))
      .filter((i) => (partyFilter === 'All' ? true : (i.dealPartyId || '') === partyFilter))
      .filter((i) => (finFilter === 'All' ? true : (i.financingSourceId || '') === finFilter))
      .filter((i) => (sgFilter === 'All' ? true : (i.stakeholderGroupIds || []).includes(sgFilter)))
      .filter((i) => (statusFilter === 'All' ? true : (i.status || '') === statusFilter))
      .filter((i) => (docFilter === 'All' ? true : i._docStatus === docFilter))
      .filter((i) => (dataFilter === 'All' ? true : (i.dataStatus || '') === dataFilter))
      .filter((i) =>
        viewMode === 'All'
          ? true
          : (i.workflowState || '') !== 'Cleared' && (i.workflowState || '') !== 'Post Close'
      )
      .filter((i) => (preset && preset.view === 'blockers' ? i._isBlocker : true))
      .filter((i) => (preset && preset.view === 'expiring' ? i._isExpiring : true))
  }, [derived, search, partyFilter, finFilter, sgFilter, statusFilter, docFilter, dataFilter, viewMode, preset])

  const statusOptions = useMemo(() => ['All', ...uniq(items.map((i) => i.status))], [items])
  const docOptions = ['All', 'Requested', 'Received', 'Rejected', 'Missing']
  const dataOptions = useMemo(() => ['All', ...uniq(items.map((i) => i.dataStatus))], [items])

  const paged = filtered.slice(0, showCount)

  return (
    <div className="split2">
      <div className="split-left">
      <div className="row between">
        <div>
          <div className="title">Checklist</div>
          <div className="muted small">
            Filters are based on Deal Party / Financing Source / Stakeholder Group + Status/Document Status/Data Status.
          </div>
        </div>

        <div className="row gap">
          <input placeholder="Search item text" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      <div className="row gap mt">
        <select className="wmin" value={partyFilter} onChange={(e) => setPartyFilter(e.target.value)}>
          <option value="All">All Deal Parties</option>
          {dealParties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <select className="wmin" value={finFilter} onChange={(e) => setFinFilter(e.target.value)}>
          <option value="All">All Financing Sources</option>
          {financingSources.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>

        <select className="wmin" value={sgFilter} onChange={(e) => setSgFilter(e.target.value)}>
          <option value="All">All Stakeholder Groups</option>
          {stakeholderGroups.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <select className="wmin" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          {statusOptions.map((s) => (
            <option key={s || 'blank'} value={s || ''}>
              {s || '(blank)'}
            </option>
          ))}
        </select>

        <select className="wmin" value={docFilter} onChange={(e) => setDocFilter(e.target.value)}>
          {docOptions.map((s) => (
            <option key={s} value={s}>
              Doc: {s}
            </option>
          ))}
        </select>

        <select className="wmin" value={dataFilter} onChange={(e) => setDataFilter(e.target.value)}>
          {dataOptions.map((s) => (
            <option key={s || 'blank'} value={s || ''}>
              Data: {s || '(blank)'}
            </option>
          ))}
        </select>

        <select className="wmin" value={viewMode} onChange={(e) => setViewMode(e.target.value)}>
          <option value="Open">View: Open</option>
          <option value="All">View: All</option>
        </select>

        <button className="link" onClick={() => setShowDebug((s) => !s)}>
          {showDebug ? 'Hide debug' : 'Debug'}
        </button>
        {showDebug ? (
          <label className="chip" title="Show spreadsheet mapping columns (Section/Sub)">
            <input type="checkbox" checked={showMapping} onChange={(e) => setShowMapping(e.target.checked)} />
            <span className="small">Mapping columns (Section/Sub)</span>
          </label>
        ) : null}
      </div>

      <div className="tablewrap mt">
        <div className="table table-compact" style={{ minWidth: gridCols }}>
          <div className="tr th tr-compact" style={{ gridTemplateColumns: gridCols }}>
            {showMapping ? (
              <div className="td td-sec">
                Sec<span className="colresizer" onMouseDown={(e) => startResize('sec', e)} />
              </div>
            ) : null}
            {showMapping ? (
              <div className="td td-sub">
                Sub<span className="colresizer" onMouseDown={(e) => startResize('sub', e)} />
              </div>
            ) : null}
            <div className="td td-text">
              Item<span className="colresizer" onMouseDown={(e) => startResize('text', e)} />
            </div>
            <div className="td td-asg">
              Party<span className="colresizer" onMouseDown={(e) => startResize('party', e)} />
            </div>
            <div className="td td-asg">
              Party Type<span className="colresizer" onMouseDown={(e) => startResize('partyType', e)} />
            </div>
            <div className="td td-asg">
              Financing<span className="colresizer" onMouseDown={(e) => startResize('fin', e)} />
            </div>
            <div className="td td-stat">
              Status<span className="colresizer" onMouseDown={(e) => startResize('status', e)} />
            </div>
            <div className="td td-wf">
              Doc Status<span className="colresizer" onMouseDown={(e) => startResize('doc', e)} />
            </div>
            <div className="td td-flg">Data Status</div>
          </div>

          {paged.map((i) => (
            <div
              key={i.id}
              className="tr tr-compact"
              style={{ gridTemplateColumns: gridCols, cursor: 'pointer' }}
              onClick={() => setSelectedId(i.id)}
            >
              {showMapping ? <div className="td td-sec">{i.sectionNo ?? ''}</div> : null}
              {showMapping ? <div className="td td-sub">{i.subSection ?? ''}</div> : null}
              <div className="td td-text">
                <div className="clamp2">{i.text}</div>
                {i._isBlocker ? (
                  <div className="small">
                    <Badge tone="bad">Blocker</Badge>
                  </div>
                ) : null}
              </div>
              <div className="td td-asg">{i._partyLabel || <span className="muted">(none)</span>}</div>
              <div className="td td-asg">{i._partyType || <span className="muted">—</span>}</div>
              <div className="td td-asg">{i._finName || <span className="muted">(none)</span>}</div>
              <div className="td td-stat">{i.status || <span className="muted">(blank)</span>}</div>
              <div className="td td-wf">
                <Pill tone={i._docStatus === 'Received' ? 'good' : i._docStatus === 'Rejected' ? 'bad' : 'warn'}>
                  {i._docStatus}
                </Pill>
              </div>
              <div className="td td-flg">{i.dataStatus || <span className="muted">(blank)</span>}</div>
            </div>
          ))}
        </div>
      </div>

      {paged.length < filtered.length ? (
        <div className="row mt">
          <button onClick={() => setShowCount((c) => c + 80)} className="primary">
            Load more
          </button>
          <div className="muted small">
            Showing {paged.length} of {filtered.length}
          </div>
        </div>
      ) : null}

      </div>

      <div className="split-right">
        <div className="panel">
          {selectedItem ? (
            <div>
              <div className="row between">
                <div className="title">Details</div>
                <div className="row gap">
                  <button onClick={() => setSelectedId(null)}>Clear</button>
                  {onOpenItem ? (
                    <button className="primary" onClick={() => onOpenItem(selectedItem.id)}>
                      Open full
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="mt">
                <ChecklistItemDetail
                  embedded
                  item={selectedItem}
                  setItems={setItems}
                  onBack={() => setSelectedId(null)}
                  dealParties={dealParties}
                  financingSources={financingSources}
                  stakeholderGroups={stakeholderGroups}
              sectionHeaderMap={sectionHeaderMap}
                />
              </div>
            </div>
          ) : (
            <div className="muted">Select a checklist row to view details.</div>
          )}
        </div>
      </div>
    </div>
  )
}

function ChecklistItemDetail({ item, setItems, onBack, dealParties, financingSources, stakeholderGroups, embedded = false }) {
  const partyMap = useMemo(() => Object.fromEntries(dealParties.map((p) => [p.id, p])), [dealParties])
  const finMap = useMemo(() => Object.fromEntries(financingSources.map((f) => [f.id, f])), [financingSources])

  const [docName, setDocName] = useState('')
  const [docUrl, setDocUrl] = useState('')

  function patch(p) {
    setItems((items) => items.map((i) => (i.id === item.id ? { ...i, ...p } : i)))
  }

  function toggleSG(id) {
    const cur = new Set(item.stakeholderGroupIds || [])
    if (cur.has(id)) cur.delete(id)
    else cur.add(id)
    patch({ stakeholderGroupIds: Array.from(cur) })
  }

  function addEvidence() {
    if (!docName.trim() || !docUrl.trim()) return
    const next = { name: docName.trim(), url: docUrl.trim(), at: new Date().toISOString() }
    const newList = [next, ...(item.evidence || [])]
    // ASSUMPTION: evidence implies doc received
    patch({
      evidence: newList,
      documentStatus: item.documentStatus && item.documentStatus !== 'Missing' ? item.documentStatus : 'Received',
    })
    setDocName('')
    setDocUrl('')
  }

  const docStatus = toDocStatus(item)

  return (
    <div className={embedded ? "detail-embedded" : "page"}>
      {embedded ? null : (
        <div className="row between">
          <div>
            <div className="title">Checklist Item</div>
            <div className="muted small">Template link: {item.templateItemId}</div>
          </div>
          <button className="primary" onClick={onBack}>
            Back
          </button>
        </div>
      )}

      <div className="card mt">
        <div className="h2">{item.text}</div>

        <div className="row gap mt">
          <div className="mini" style={{ flex: 1 }}>
            <div className="muted small">Deal Party</div>
            <select value={item.dealPartyId || ''} onChange={(e) => patch({ dealPartyId: e.target.value || null })}>
              <option value="">(none)</option>
              {dealParties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.type})
                </option>
              ))}
            </select>
          </div>

          <div className="mini" style={{ flex: 1 }}>
            <div className="muted small">Financing Source</div>
            <select
              value={item.financingSourceId || ''}
              onChange={(e) => patch({ financingSourceId: e.target.value || null })}
            >
              <option value="">(none)</option>
              {financingSources.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.type})
                </option>
              ))}
            </select>
          </div>

          <div className="mini" style={{ flex: 1 }}>
            <div className="muted small">Status</div>
            <select value={item.status || ''} onChange={(e) => patch({ status: e.target.value || null })}>
              <option value="">(blank)</option>
              <option value="Need">Need</option>
              <option value="Post Closing">Post Closing</option>
            </select>
          </div>

          <div className="mini" style={{ flex: 1 }}>
            <div className="muted small">Document Status</div>
            <select value={docStatus} onChange={(e) => patch({ documentStatus: e.target.value })}>
              {['Requested', 'Received', 'Rejected', 'Missing'].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="mini" style={{ flex: 1 }}>
            <div className="muted small">Data Status</div>
            <input
              placeholder="(blank)"
              value={item.dataStatus || ''}
              onChange={(e) => patch({ dataStatus: e.target.value || null })}
            />
          </div>
        </div>

        <div className="mt">
          <div className="title">Applies to Stakeholder Groups</div>
          <div className="muted small">
            Derived from Task Library defaults (admin).
          </div>

          <div className="row gap mt" style={{ flexWrap: 'wrap' }}>
            {(item.stakeholderGroupIds || []).length === 0 ? (
              <span className="muted small">None</span>
            ) : (
              (item.stakeholderGroupIds || []).map((id) => {
                const sg = stakeholderGroups.find((s) => s.id === id)
                return (
                  <span key={id} className="pill">
                    {sg ? sg.name : id}
                  </span>
                )
              })
            )}
          </div>
        </div>

        <div className="mt">
          <div className="title">Evidence</div>
          <div className="muted small">Links only in prototype.</div>

          <div className="row gap mt">
            <input placeholder="Evidence name" value={docName} onChange={(e) => setDocName(e.target.value)} />
            <input placeholder="URL" value={docUrl} onChange={(e) => setDocUrl(e.target.value)} />
            <button className="primary" onClick={addEvidence}>
              Add
            </button>
          </div>

          <div className="mt">
            {(item.evidence || []).length ? (
              (item.evidence || []).map((d, idx) => (
                <div key={idx} className="listitem">
                  <a href={d.url} target="_blank" rel="noreferrer">
                    {d.name}
                  </a>
                  <div className="muted small">{d.at}</div>
                </div>
              ))
            ) : (
              <div className="muted">No evidence linked.</div>
            )}
          </div>
        </div>

        <div className="mt">
          <div className="title">Review outcomes</div>
          <div className="muted small">ASSUMPTION: multiple outcomes per item supported.</div>
          <div className="mt">
            {(item.reviewOutcomes || []).length ? (
              (item.reviewOutcomes || []).map((o, idx) => (
                <div key={idx} className="listitem">
                  <div className="row between">
                    <div className="small">{o.track}</div>
                    <Badge tone={o.outcome === 'Approve' ? 'good' : o.outcome === 'Reject' ? 'bad' : 'warn'}>{o.outcome}</Badge>
                  </div>
                  <div className="small muted">{o.comments}</div>
                  <div className="muted small">{o.at}</div>
                </div>
              ))
            ) : (
              <div className="muted">No outcomes yet.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}



function TaskLibraryPage({ template, templateItems, setTemplateItems, sectionHeaderMap, roleOptions }) {
  const [categoryQuery, setCategoryQuery] = useState('')
  const [showMapping, setShowMapping] = useState(false)
  const [taskView, setTaskView] = useState('category') // 'category' | 'all'
  const [collapsedSections, setCollapsedSections] = useState(() => ({}))
  const [lastAddedTaskId, setLastAddedTaskId] = useState(null)
  const taskInputRefs = useRef({})
  const [catMenuOpen, setCatMenuOpen] = useState(false)
  const catMenuRef = useRef(null)

  const categories = useMemo(() => {
    return (templateItems || [])
      .filter((x) => {
        if (!(x?.rowType === 'Headers' && x?.sectionNo != null && x.isActive !== false)) return false
        const title = String(normalizeCategoryTitle(x.text) || '').trim().toLowerCase()
        return !EXCLUDED_TASK_LIBRARY_CATEGORIES.has(title)
      })
      .slice()
      .sort((a, b) => Number(a.sortOrder ?? a.sectionNo ?? 0) - Number(b.sortOrder ?? b.sectionNo ?? 0))
  }, [templateItems])

  const allTasks = useMemo(() => {
    const excluded = excludedSectionNos(templateItems)
    return (templateItems || [])
      .filter((x) => x?.rowType === 'Task' && x?.sectionNo != null && x.isActive !== false && !excluded.has(Number(x.sectionNo)))
      .slice()
      .sort((a, b) => Number(a.sortOrder ?? a.rowIndex ?? 0) - Number(b.sortOrder ?? b.rowIndex ?? 0))
  }, [templateItems])

  const filteredCategories = useMemo(() => {
    const q = categoryQuery.trim().toLowerCase()
    if (!q) return categories
    return categories.filter((c) => String(c.text || '').toLowerCase().includes(q))
  }, [categories, categoryQuery])

  const [selectedSectionNo, setSelectedSectionNo] = useState(() => categories?.[0]?.sectionNo ?? 0)

  useEffect(() => {
    if (!categories?.length) return
    const exists = categories.some((c) => c.sectionNo === selectedSectionNo)
    if (!exists) setSelectedSectionNo(categories[0].sectionNo)
  }, [categories, selectedSectionNo])

  const selectedCategory = useMemo(() => categories.find((c) => c.sectionNo === selectedSectionNo) || null, [categories, selectedSectionNo])
  const tasksForSelected = useMemo(() => {
    return (allTasks || [])
      .filter((t) => t.sectionNo === selectedSectionNo)
      .slice()
      .sort((a, b) => Number(a.sortOrder ?? a.rowIndex ?? 0) - Number(b.sortOrder ?? b.rowIndex ?? 0))
  }, [allTasks, selectedSectionNo])

  const tasksBySection = useMemo(() => {
    const map = {}
    ;(allTasks || []).forEach((t) => {
      const k = String(t.sectionNo)
      map[k] = map[k] || []
      map[k].push(t)
    })
    // Ensure tasks are ordered inside each section
    Object.keys(map).forEach((k) => {
      map[k] = map[k].slice().sort((a, b) => Number(a.sortOrder ?? a.rowIndex ?? 0) - Number(b.sortOrder ?? b.rowIndex ?? 0))
    })
    return map
  }, [allTasks])

  const roles = roleOptions && roleOptions.length ? roleOptions : ['Closing Manager']

  function categoryName(sectionNo) {
    return (categories.find((c) => Number(c.sectionNo) === Number(sectionNo))?.text || sectionHeaderMap?.[String(sectionNo)] || `Category ${sectionNo}`).trim()
  }

  function updateItem(id, patch) {
    setTemplateItems((prev) => (prev || []).map((it) => (it.id === id ? { ...it, ...patch, modifiedOn: new Date().toISOString() } : it)))
  }

  function softDeleteCategory(sectionNo) {
    setTemplateItems((prev) =>
      (prev || []).map((it) => {
        if (it?.sectionNo == null) return it
        if (Number(it.sectionNo) !== Number(sectionNo)) return it
        if (it.isActive === false) return it
        return { ...it, isActive: false, modifiedOn: new Date().toISOString() }
      })
    )
  }

  function softDeleteTask(taskId) {
    setTemplateItems((prev) => (prev || []).map((it) => (it.id === taskId ? { ...it, isActive: false, modifiedOn: new Date().toISOString() } : it)))
  }

  function nextId(items) {
    const max = (items || []).reduce((m, it) => {
      const s = String(it?.id ?? '')
      const n = Number(s.replace(/\D/g, ''))
      return Number.isFinite(n) ? Math.max(m, n) : m
    }, 0)
    return `ti_${String(max + 1).padStart(4, '0')}`
  }

  const [newCategoryName, setNewCategoryName] = useState('')
  function addCategory() {
    const name = newCategoryName.trim()
    if (!name) return
    const nameKey = name.toLowerCase()

    setTemplateItems((prev) => {
      const items = prev || []
      const activeHeaders = items.filter((x) => x?.rowType === 'Headers' && x?.sectionNo != null && x.isActive !== false)
      if (activeHeaders.some((h) => String(h.text || '').trim().toLowerCase() === nameKey)) return items

      const maxSection = activeHeaders.reduce((m, x) => Math.max(m, Number(x.sectionNo) || 0), 0)
      const sectionNo = maxSection + 1
      const id = nextId(items)
      const sortOrder = activeHeaders.length + 1
      return [
        ...items,
        {
          id,
          rowType: 'Headers',
          sectionNo,
          text: name,
          isActive: true,
          sortOrder,
          createdOn: new Date().toISOString(),
          modifiedOn: new Date().toISOString(),
        },
      ]
    })
    setNewCategoryName('')
  }

  function addTask() {
    if (selectedCategory == null) return
    let newId = null
    setTemplateItems((prev) => {
      const items = prev || []
      const tasksInCategory = items.filter((x) => x?.rowType === 'Task' && x?.sectionNo === selectedSectionNo && x.isActive !== false)
      newId = nextId(items)
      const sortOrder = tasksInCategory.length + 1
      return [
        ...items,
        {
          id: newId,
          rowType: 'Task',
          sectionNo: selectedSectionNo,
          text: '',
          assignedRole: roles[0] || 'Closing Manager',
          isActive: true,
          sortOrder,
          createdOn: new Date().toISOString(),
          modifiedOn: new Date().toISOString(),
          subSection: '',
          rowIndex: null,
        },
      ]
    })
    if (newId) setLastAddedTaskId(newId)
  }

  useEffect(() => {
    if (!lastAddedTaskId) return
    const el = taskInputRefs.current[lastAddedTaskId]
    if (el && typeof el.focus === 'function') el.focus()
  }, [lastAddedTaskId])

  useEffect(() => {
    function onDocDown(e) {
      if (!catMenuRef.current) return
      if (!catMenuRef.current.contains(e.target)) setCatMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [])

  useEffect(() => {
    // Close menus when context changes
    setCatMenuOpen(false)
  }, [selectedSectionNo, taskView])

  function toggleSection(sectionNo) {
    const key = String(sectionNo)
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev?.[key] }))
  }

  function moveTask(taskId, dir) {
    if (taskView !== 'category') return
    const list = tasksForSelected
    const idx = list.findIndex((t) => t.id === taskId)
    const swapWith = dir === 'up' ? idx - 1 : idx + 1
    if (idx < 0 || swapWith < 0 || swapWith >= list.length) return

    const a = list[idx]
    const b = list[swapWith]
    setTemplateItems((prev) =>
      (prev || []).map((it) => {
        if (it.id === a.id) return { ...it, sortOrder: b.sortOrder, modifiedOn: new Date().toISOString() }
        if (it.id === b.id) return { ...it, sortOrder: a.sortOrder, modifiedOn: new Date().toISOString() }
        return it
      })
    )
  }

  return (
    <div className="page">
      <div className="pageHeader">
        <div>
          <div className="pageTitle">Task Library</div>
          <div className="pageSubTitle">Admin: Categories (Task Groups) + Tasks</div>
        </div>
        <div className="row" style={{ gap: 10, alignItems: 'center' }}>
          <label className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'nowrap' }}>
            <input type="checkbox" checked={showMapping} onChange={(e) => setShowMapping(e.target.checked)} />
            <span className="muted">Show mapping columns</span>
          </label>
          <div className="seg">
            <button className={taskView === 'category' ? 'segBtn segBtnActive' : 'segBtn'} onClick={() => setTaskView('category')}>
              Selected category
            </button>
            <button className={taskView === 'all' ? 'segBtn segBtnActive' : 'segBtn'} onClick={() => setTaskView('all')}>
              All tasks
            </button>
          </div>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: '340px 1fr', gap: 12, alignItems: 'start' }}>
        {/* Categories */}
        <div className="card" style={{ padding: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div className="cardTitle">Categories</div>
            <span className="pill">{categories.length}</span>
          </div>

          <div className="row" style={{ gap: 8, marginTop: 10 }}>
            <input className="input" placeholder="Search Categories..." value={categoryQuery} onChange={(e) => setCategoryQuery(e.target.value)} />
          </div>

          <div className="list" style={{ maxHeight: '62vh', overflow: 'auto', marginTop: 10 }}>
            {filteredCategories.map((c) => {
              const active = c.sectionNo === selectedSectionNo
              const count = allTasks.filter((t) => t.sectionNo === c.sectionNo).length
              return (
                <div key={c.id} className={active ? 'listItem listItemActive' : 'listItem'} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button
                    className="link"
                    style={{ flex: 1, textAlign: 'left' }}
                    onClick={() => setSelectedSectionNo(c.sectionNo)}
                  >
                    <div style={{ fontWeight: 600 }}>{c.text}</div>
                    <div className="muted" style={{ fontSize: 12 }}>{count} tasks</div>
                  </button>
                  <button className="iconBtn" title="Delete category" onClick={() => softDeleteCategory(c.sectionNo)}>
                    🗑
                  </button>
                </div>
              )
            })}
          </div>

          <div className="divider" style={{ margin: '12px 0' }} />
          <div className="row" style={{ gap: 8 }}>
            <input className="input" placeholder="Add category" value={newCategoryName} onChange={(e) => setNewCategoryName(e.target.value)} />
            <button className="btnPrimary" onClick={addCategory}>Add</button>
          </div>
        </div>

        {/* Tasks */}
        <div className="card" style={{ padding: 12 }}>
          {taskView === 'category' ? (
            <>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <div style={{ flex: 1, minWidth: 260 }}>
                  <input
                    className="input"
                    style={{ fontSize: 18, fontWeight: 700, padding: '8px 10px' }}
                    value={selectedCategory?.text || ''}
                    onChange={(e) => selectedCategory && updateItem(selectedCategory.id, { text: e.target.value })}
                    placeholder="Select a category"
                    disabled={!selectedCategory}
                  />
                </div>
              <div ref={catMenuRef} style={{ position: 'relative' }}>
                <button className="iconBtn" title="Category actions" onClick={() => setCatMenuOpen((v) => !v)} disabled={!selectedCategory}>
                  ⋯
                </button>
                {catMenuOpen && selectedCategory ? (
                  <div className="menu">
                    <button className="menuItem danger" onClick={() => { softDeleteCategory(selectedCategory.sectionNo); setCatMenuOpen(false) }}>
                      Delete category
                    </button>
                  </div>
                ) : null}
              </div>
              </div>

              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 10 }}>
                <div className="muted" style={{ fontWeight: 600 }}>
                  Tasks ({tasksForSelected.length})
                </div>
                <button className="btnPrimary" onClick={addTask} disabled={!selectedCategory}>
                  + Add Task
                </button>
              </div>

              <div style={{ marginTop: 12, overflowX: 'auto' }}>
                <table className="table" style={{ minWidth: showMapping ? 980 : 820 }}>
                  <thead>
                    <tr>
                      <th>Task</th>
                      <th style={{ width: 240 }}>Default Assigned Role</th>
                      {showMapping ? <th style={{ width: 110 }}>Section</th> : null}
                      {showMapping ? <th style={{ width: 110 }}>Subsection</th> : null}
                      {showMapping ? <th style={{ width: 110 }}>Row ID</th> : null}
                      <th style={{ width: 120 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {tasksForSelected.map((t) => (
                      <tr key={t.id}>
                        <td>
                          <input
                            className="input"
                            ref={(el) => {
                              if (el) taskInputRefs.current[t.id] = el
                            }}
                            value={t.text}
                            placeholder="New task"
                            onChange={(e) => updateItem(t.id, { text: e.target.value })}
                          />
                        </td>
                        <td>
                          <select className="input" value={t.assignedRole || ''} onChange={(e) => updateItem(t.id, { assignedRole: e.target.value })}>
                            <option value="">—</option>
                            {roles.map((r) => (
                              <option key={r} value={r}>{r}</option>
                            ))}
                          </select>
                        </td>
                        {showMapping ? <td className="muted">{t.sectionNo ?? ''}</td> : null}
                        {showMapping ? <td className="muted">{t.subSection ?? ''}</td> : null}
                        {showMapping ? <td className="muted">{t.rowIndex ?? ''}</td> : null}
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <button className="iconBtn" title="Move up" onClick={() => moveTask(t.id, 'up')}>↑</button>
                          <button className="iconBtn" title="Move down" onClick={() => moveTask(t.id, 'down')}>↓</button>
                          <button className="iconBtn" title="Delete" onClick={() => softDeleteTask(t.id)}>🗑</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <div>
                  <div className="cardTitle">All Tasks</div>
                  <div className="muted" style={{ marginTop: 4 }}>Grouped by category (in template order).</div>
                </div>
              </div>

              <div style={{ marginTop: 12 }}>
                {filteredCategories.map((c) => {
                  const key = String(c.sectionNo)
                  const tasks = tasksBySection[key] || []
                  const collapsed = !!collapsedSections[key]
                  return (
                    <div key={c.id} className="card" style={{ padding: 10, marginBottom: 10, background: '#faf9f8' }}>
                      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                        <button className="link" onClick={() => toggleSection(c.sectionNo)} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ width: 14, display: 'inline-block' }}>{collapsed ? '▸' : '▾'}</span>
                          <span style={{ fontWeight: 700 }}>{c.text}</span>
                          <span className="pill">{tasks.length}</span>
                        </button>
                      </div>

                      {!collapsed ? (
                        <div style={{ marginTop: 10, overflowX: 'auto' }}>
                          {tasks.length ? (
                            <table className="table" style={{ minWidth: showMapping ? 980 : 820 }}>
                              <thead>
                                <tr>
                                  <th>Task</th>
                                  <th style={{ width: 240 }}>Default Assigned Role</th>
                                  {showMapping ? <th style={{ width: 110 }}>Section</th> : null}
                                  {showMapping ? <th style={{ width: 110 }}>Subsection</th> : null}
                                  {showMapping ? <th style={{ width: 110 }}>Row ID</th> : null}
                                  <th style={{ width: 80 }} />
                                </tr>
                              </thead>
                              <tbody>
                                {tasks.map((t) => (
                                  <tr key={t.id}>
                                    <td>
                                      <input className="input" value={t.text} onChange={(e) => updateItem(t.id, { text: e.target.value })} />
                                    </td>
                                    <td>
                                      <select className="input" value={t.assignedRole || ''} onChange={(e) => updateItem(t.id, { assignedRole: e.target.value })}>
                                        <option value="">—</option>
                                        {roles.map((r) => (
                                          <option key={r} value={r}>{r}</option>
                                        ))}
                                      </select>
                                    </td>
                                    {showMapping ? <td className="muted">{t.sectionNo ?? ''}</td> : null}
                                    {showMapping ? <td className="muted">{t.subSection ?? ''}</td> : null}
                                    {showMapping ? <td className="muted">{t.rowIndex ?? ''}</td> : null}
                                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                                      <button className="iconBtn" title="Delete" onClick={() => softDeleteTask(t.id)}>🗑</button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          ) : (
                            <div className="muted" style={{ padding: 10 }}>No tasks in this category.</div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}


export default function App() {
  const [role, setRole] = useState('Closing Manager')
  const [page, setPage] = useState('deals')
  const [dealLoaded, setDealLoaded] = useState((seed.checklistItems || []).length > 0)
  const [dealTab, setDealTab] = useState('checklist')

  const [deal] = useState(seed.deal)
  const [template] = useState(seed.checklistTemplate)
  const [templateItems, setTemplateItems] = useState(() => normalizeTemplateItems(seed.templateItems || []))
  const [stakeholderGroups] = useState(seed.stakeholderGroups || [])
  const sectionHeaderMap = useMemo(() => buildSectionHeaderMap(templateItems), [templateItems])

  const roleOptions = useMemo(() => extractRoleOptions(templateItems), [templateItems])
  const dealFieldsBundle = useMemo(() => buildDealFieldDescriptors(templateItems), [templateItems])
  const [dealInfo, setDealInfo] = useState({})
  const [dealTeam, setDealTeam] = useState({})

  useEffect(() => {
    // Keep the "Act as" role valid as options change.
    if (!(roleOptions || []).length) return
    if ((roleOptions || []).includes(role)) return
    const fallback = roleOptions.includes('Closing Manager') ? 'Closing Manager' : roleOptions[0]
    setRole(fallback)
  }, [roleOptions, role])

  useEffect(() => {
    // Initialize Deal Info fields (placeholders are handled by the UI).
    const fields = dealFieldsBundle?.fields || []
    if (!fields.length) return
    setDealInfo((prev) => {
      const next = { ...(prev || {}) }
      fields.forEach((f) => {
        if (next[f.key] != null) return
        const label = String(f.label || '').toLowerCase()
        if (label.includes('overall status')) next[f.key] = 'In Progress'
        else if (label.trim() === 'fund name') next[f.key] = 'MHEG Fund 62'
        else if (label.includes('property address')) next[f.key] = '123 Main St'
        else next[f.key] = ''
      })
      return next
    })
  }, [dealFieldsBundle])

  useEffect(() => {
    // Initialize Deal Team mapping.
    if (!(roleOptions || []).length) return
    setDealTeam((prev) => {
      const next = { ...(prev || {}) }
      roleOptions.forEach((r) => {
        if (next[r] == null) next[r] = PEOPLE[0]
      })
      return next
    })
  }, [roleOptions])

  const [sectionRules, setSectionRules] = useState(() => buildInitialSectionRules(seed.templateItems || []))
  const [templateAppliedAt, setTemplateAppliedAt] = useState((seed.checklistItems || []).length ? 'Demo seed' : null)

  const [dealParties, setDealParties] = useState(seed.dealParties || [])
  const [financingSources, setFinancingSources] = useState(seed.financingSources || [])
  const [checklistItems, setChecklistItems] = useState(seed.checklistItems || [])

  // Ensure invalid/excluded categories never show up in instantiated deal checklist items.
  useEffect(() => {
    const excluded = excludedSectionNos(templateItems)
    if (!excluded.size) return
    setChecklistItems((prev) => (prev || []).filter((ci) => !excluded.has(Number(ci.sectionNo))))
  }, [templateItems])

  const [activeItemId, setActiveItemId] = useState(null)
  const [presetChecklistFilter, setPresetChecklistFilter] = useState(null)

  function instantiateFromTemplate() {
    // Rebuild checklist items from Template Items (Task rows only)
    const excluded = excludedSectionNos(templateItems)
    const tasks = (templateItems || [])
      .filter((t) => t.rowType === 'Task' && t.isActive !== false && !excluded.has(Number(t.sectionNo)))
      .slice()
      .sort((a, b) => Number(a.sortOrder ?? a.rowIndex ?? 0) - Number(b.sortOrder ?? b.rowIndex ?? 0))
    const now = () => new Date().toISOString()

    const rebuilt = tasks.map((t, idx) => ({
      id: `ci_${String(idx + 1).padStart(4, '0')}`,
      dealId: deal.id,
      templateItemId: t.id,
      sectionNo: t.sectionNo,
      subSection: t.subSection,
      text: t.text,
      assignedRole: t.assignedRole,
      assignedTo:
        dealTeam?.[t.assignedRole] && dealTeam?.[t.assignedRole] !== PEOPLE[0]
          ? dealTeam[t.assignedRole]
          : null,
      status: t.status,
      documentStatus: null,
      dataStatus: t.dataStatus,
      documentDate: t.documentDate,
      docExpOverride: t.docExpOverride,
      daysToExp: t.daysToExp,
      docExpiration: t.docExpiration,
      flags: t.flags || {},
      workflowState: null,
      partyType: sectionHeaderMap[String(t.sectionNo ?? '')] || '',
      dealPartyId: findDealPartyIdForHeader(sectionHeaderMap[String(t.sectionNo ?? '')], dealParties),
      financingSourceId: findFinancingSourceIdForHeader(sectionHeaderMap[String(t.sectionNo ?? '')], financingSources),
      stakeholderGroupIds: Array.isArray(sectionRules[String(t.sectionNo ?? '')]) ? [...sectionRules[String(t.sectionNo ?? '')]] : [],
      evidence: [],
      reviewOutcomes: [],
      externalUploaded: false,
    }))

    // Demo narrative (ASSUMPTION): seed a few meaningful states so Readiness has signal
    rebuilt.slice(0, 3).forEach((i) => {
      i.workflowState = 'Requested'
      i.documentStatus = 'Requested'
      i.dealPartyId = i.dealPartyId || dealParties[0]?.id || null
    })
    rebuilt.slice(3, 5).forEach((i) => {
      i.workflowState = 'In Review'
      i.documentStatus = 'Received'
      i.evidence = [{ name: 'Demo doc link', url: 'https://example.com/doc', at: now() }]
      i.dealPartyId = i.dealPartyId || dealParties[3]?.id || null
      i.financingSourceId = i.financingSourceId || financingSources[0]?.id || null
    })
    const rev = rebuilt.slice(5, 7)
    if (rev.length >= 2) {
      rev[0].workflowState = 'Revision Requested'
      rev[0].documentStatus = 'Received'
      rev[0].reviewOutcomes = [{ track: 'Legal', outcome: 'Questions', comments: 'Demo: reviewer has questions.', at: now() }]
      rev[0].evidence = [{ name: 'Draft document', url: 'https://example.com/draft', at: now() }]
      rev[1].workflowState = 'Revision Requested'
      rev[1].documentStatus = 'Rejected'
      rev[1].reviewOutcomes = [{ track: 'Financial', outcome: 'Reject', comments: 'Demo: reviewer rejected; needs correction.', at: now() }]
      rev[1].evidence = [{ name: 'Submitted version', url: 'https://example.com/submitted', at: now() }]
    }
    rebuilt.slice(7, 9).forEach((i) => {
      i.workflowState = 'Cleared'
      i.documentStatus = 'Received'
      i.reviewOutcomes = [{ track: 'Underwriting Model', outcome: 'Approve', comments: 'Demo: approved.', at: now() }]
      i.evidence = [{ name: 'Final doc', url: 'https://example.com/final', at: now() }]
    })
    const exp = rebuilt.filter((i) => i.daysToExp == null).slice(0, 2)
    exp.forEach((i) => {
      i.daysToExp = 14
      i.docExpiration = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)
      i.documentStatus = i.documentStatus || 'Received'
      i.evidence = i.evidence?.length ? i.evidence : [{ name: 'Demo expiring doc', url: 'https://example.com/expiring', at: now() }]
    })

    setTemplateAppliedAt(new Date().toISOString())
    setChecklistItems(rebuilt)
    setPage('deal')
    setDealLoaded(true)
    setDealTab('info')
    setActiveItemId(null)
  }

  const breadcrumbs = useMemo(() => {
    const map = { deals: ['Deals'], deal: ['Deals', deal.name], taskLibrary: ['Task Library'] }
    const base = map[page] || ['']
    return activeItemId ? [...base, 'Checklist Item'] : base
  }, [page, deal.name, activeItemId])

  // Task Library is admin-only via left nav.

  function openDeal() {
    setDealLoaded(true)
    setActiveItemId(null)
    setDealTab('info')
    setPage('deal')
  }

  function goHome() {
    setActiveItemId(null)
    setPresetChecklistFilter(null)
    setPage(dealLoaded ? 'deal' : 'deals')
  }

  function openItem(id) {
    setActiveItemId(id)
  }

  const activeItem = useMemo(() => checklistItems.find((i) => i.id === activeItemId) || null, [checklistItems, activeItemId])

  return (
    <div className="shell">
      <TopBar role={role} setRole={setRole} roleOptions={roleOptions} breadcrumbs={breadcrumbs} onHome={goHome} />
      <div className="body">
        <LeftNav
          page={page}
          setPage={(p) => {
            setActiveItemId(null)
            setPresetChecklistFilter(null)
            setPage(p)
          }}
          dealLoaded={dealLoaded}
        />

        <div className="content">
          {activeItem ? (
            <ChecklistItemDetail
              item={activeItem}
              setItems={setChecklistItems}
              onBack={() => setActiveItemId(null)}
              dealParties={dealParties}
              financingSources={financingSources}
              stakeholderGroups={stakeholderGroups}
              sectionHeaderMap={sectionHeaderMap}
            />
          ) : page === 'deals' ? (
            <DealsPage deal={deal} onOpenDeal={openDeal} />
          ) : page === 'deal' ? (
            <DealPage
              deal={deal}
              template={template}
              templateAppliedAt={templateAppliedAt}
              demoNotes={seed.meta?.notes || []}
              dealTab={dealTab}
              setDealTab={setDealTab}
              dealFieldsBundle={dealFieldsBundle}
              dealInfo={dealInfo}
              setDealInfo={setDealInfo}
              roleOptions={roleOptions}
              dealTeam={dealTeam}
              setDealTeam={setDealTeam}
              checklistItems={checklistItems}
              setChecklistItems={setChecklistItems}
              dealParties={dealParties}
              setDealParties={setDealParties}
              financingSources={financingSources}
              setFinancingSources={setFinancingSources}
              stakeholderGroups={stakeholderGroups}
              sectionHeaderMap={sectionHeaderMap}
              onOpenItem={openItem}
              presetChecklistFilter={presetChecklistFilter}
              setPresetChecklistFilter={setPresetChecklistFilter}
            />
          ) : page === 'taskLibrary' ? (
            <TaskLibraryPage
              template={template}
              templateItems={templateItems}
              setTemplateItems={setTemplateItems}
              sectionHeaderMap={sectionHeaderMap}
              roleOptions={roleOptions}
            />
          ) : (

            <div className="page">
              <div className="card">Not found.</div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
