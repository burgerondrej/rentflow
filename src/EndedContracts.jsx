import React from 'react'
import { useApp } from './AppContext.jsx'
import { FirmBadge } from './FirmUI.jsx'
import { SectionHeader } from './UI.jsx'
import { StatusPill } from './StatusUI.jsx'
import { requestContractAction } from './shortcuts.js'
import { cauceInfo, tenantDebtForContract, fmtKc } from './CauceUI.jsx'
import { expiredContracts, nextContractOf, contractSubject, parseDate, firmColors } from './utils.js'

// ─────────────────────────────────────────
// DASHBOARD – SMLOUVY, KTERÉ SKONČILY (mezi Nejbližšími termíny a kartami končících smluv)
// Propadlé = aktivní smlouva po konci, čeká na rozhodnutí. Ukončené automaticky = starou smlouvu nahradila nová
// (provede AppContext při spuštění), zůstávají tu do „Beru na vědomí“. Když není co řešit, nic se nezobrazí.
// ─────────────────────────────────────────
const days = (n) => `${n} ${n === 1 ? 'den' : n < 5 ? 'dny' : 'dní'}`
const termOf = (c) => `nová od ${c.start} ${c.end ? `do ${c.end}` : 'na dobu neurčitou'}`

export default function EndedContracts({ onOpen }) {
  const { contracts = [], assets = [], tenants = [], payments = [], cauceSettlements = [], getFirm, theme, isReadOnly,
    autoEnded = [], undoAutoEnd, acknowledgeAutoEnded, confirmAction } = useApp()
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const expired = expiredContracts(contracts)
  const ended = autoEnded.map(e => ({ e, c: contracts.find(c => c.id === e.id), next: contracts.find(c => c.id === e.nextId) }))
    .filter(x => x.c && x.c.status === 'archived' && x.c.end === x.e.end)
  if (!expired.length && !ended.length) return null

  const ctx = { payments, contracts, assets }
  const assetOf = (c) => assets.find(a => a.id === c.assetId)
  const nameOf = (c) => tenants.find(t => t.id === c.tenantId)?.name || 'Neznámý'
  const act = (c, action) => (ev) => { ev.stopPropagation(); requestContractAction(c.id, action); onOpen(c.id) }

  const row = (c, sub, right, buttons, i) => {
    const firm = getFirm ? getFirm(contractSubject(c, assets)) : null
    return (
      <div key={c.id} onClick={() => onOpen(c.id)} data-morph={`contract:${c.id}`}
        style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, padding: '10px 16px', cursor: 'pointer', borderTop: i ? '1px solid var(--border)' : 'none',
          boxShadow: `inset 5px 0 0 ${firm ? firmColors(firm.color, theme).mid : '#64748B'}` }}>
        <FirmBadge firm={firm} size={26} />
        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{assetOf(c)?.unit || 'Neznámý předmět'} – {nameOf(c)}</div>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text2)' }}>{sub}</div>
        </div>
        {right}
        {buttons && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{buttons}</div>}
      </div>
    )
  }
  const band = (tone, text) => (
    <div style={{ padding: '6px 16px', fontSize: 12, fontWeight: 800, background: `var(--tone-${tone}-soft)`, color: `var(--tone-${tone}-text)`, borderTop: `1px solid var(--tone-${tone}-border)`, borderBottom: `1px solid var(--tone-${tone}-border)` }}>{text}</div>
  )

  return (
    <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', marginBottom: 28, boxShadow: '0 2px 10px rgba(0,0,0,0.04)' }}>
      <SectionHeader icon="⌛" tone={expired.length ? 'red' : 'green'} title="Smlouvy, které skončily"
        actions={ended.length > 0 && !isReadOnly && (
          <button className="btn btn-sm btn-tone-green" title="Skryje seznam automaticky ukončených smluv (smlouvy zůstanou ukončené)" onClick={() => acknowledgeAutoEnded()}>✓ Beru na vědomí</button>
        )} />
      {expired.length > 0 && <>
        {band('red', `Propadlé – čekají na rozhodnutí (${expired.length})`)}
        {expired.map((c, i) => {
          const n = Math.round((today - parseDate(c.end)) / 86400000)
          const next = nextContractOf(c, contracts, assets)
          const cauce = cauceInfo(c, contracts, cauceSettlements)
          const debt = tenantDebtForContract(c, ctx)
          const canAmend = ['residential', 'commercial'].includes(assetOf(c)?.type) // záložka Dodatky je jen u bytů a komerčních
          return row(c, <>
            skončila {c.end}{next ? ` · ${termOf(next)}` : ''}{cauce?.status === 'held' ? ` · kauce ${fmtKc(cauce.amount)}` : ''}
            {debt > 0 && <span style={{ color: 'var(--tone-red-text)', fontWeight: 800 }}> · dluh nájemce {fmtKc(debt)}</span>}
          </>, <StatusPill kind="expired" text={`Propadlá ${days(n)}`} size="sm" />, !isReadOnly && <>
            {canAmend && <button className="btn btn-sm btn-tone-blue" onClick={act(c, 'extend')}>Prodloužit dodatkem</button>}
            {!next && <button className="btn btn-sm btn-tone-green" onClick={act(c, 'renew')}>Navazující smlouva</button>}
            <button className="btn btn-sm btn-tone-amber" onClick={act(c, 'end')}>Ukončit</button>
          </>, i)
        })}
      </>}
      {ended.length > 0 && <>
        {band('green', `Ukončeno automaticky – pokračuje nová smlouva (${ended.length})`)}
        {ended.map(({ e, c, next }, i) => {
          const cauce = cauceInfo(c, contracts, cauceSettlements)
          return row(c, <>
            skončila {c.end}{next ? ` · ${next.tenantId !== c.tenantId ? `${nameOf(next)}, ` : ''}${termOf(next)}` : ''}
            {cauce?.status === 'toReturn' && <span style={{ color: 'var(--tone-amber-text)', fontWeight: 800 }}> · kauce {fmtKc(cauce.amount)} k vrácení</span>}
          </>, null, !isReadOnly && (
            <button className="btn btn-sm" onClick={ev => { ev.stopPropagation(); confirmAction({
              title: 'Vrátit smlouvu mezi platné?',
              text: `Smlouva „${assetOf(c)?.unit || ''} – ${nameOf(c)}“ bude znovu aktivní (konec ${c.end} zůstane) a přesune se mezi propadlé. RentFlow ji už sám neukončí.`,
              okLabel: 'Vrátit zpět', onOk: () => undoAutoEnd(e.id),
            }) }}>↩ Vrátit zpět</button>
          ), i)
        })}
      </>}
    </div>
  )
}
