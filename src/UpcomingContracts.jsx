import React from 'react'
import { useApp } from './AppContext.jsx'
import { SectionHeader } from './UI.jsx'
import { StatusPill, contractStatus } from './StatusUI.jsx'
import { upcomingAssetContracts, isUpcomingContract, isContractOccupying, getEffectiveValuesAt, getEffectiveValuesToday, tenancySince, CONTRACT_ONLY_TYPES, parseDate, contractShowsVat } from './utils.js'

// ─────────────────────────────────────────
// BUDOUCÍ SMLOUVY PŘEDMĚTU – už zadané, ale ještě nezačaly (karta v Portfoliu, detail předmětu → Přehled).
// Částky = hodnoty platné k začátku smlouvy.
// ─────────────────────────────────────────
const isIncluded = (c) => c.paymentFrequency === 'Zahrnuto v nájemném'
const rentOf = (c, ev) => isIncluded(c) ? 0 : ev.rent + ev.parking + ev.flatFee
const rentAtStart = (c) => rentOf(c, getEffectiveValuesAt(c, parseDate(c.start)))
const PER = { 'Čtvrtletně': ' / čtvrtletí', 'Pololetně': ' / pololetí', 'Ročně': ' / rok' }
const perOf = (c) => PER[c.paymentFrequency] || ' / měs.'
const kc = (n) => `${n.toLocaleString('cs-CZ')}\u00a0Kč`

/** Řádek na kartě předmětu: „od 1. 1. 2027: 4 smlouvy · 45 000 Kč / měs.“ (jeden řádek za každé datum začátku) */
export function UpcomingLine({ assetId, borderColor }) {
  const { contracts = [], tenants = [] } = useApp()
  const list = upcomingAssetContracts(contracts, assetId)
  if (!list.length) return null
  const byStart = new Map()
  list.forEach(c => { const k = parseDate(c.start).getTime(); byStart.set(k, [...(byStart.get(k) || []), c]) })
  return (
    <div style={{ padding: '8px 12px', background: 'var(--tone-blue-soft)', borderRadius: 10, border: `1.5px solid ${borderColor || 'var(--tone-blue-border)'}` }}>
      {[...byStart.values()].map(cs => {
        const paying = cs.filter(c => !isIncluded(c))
        const samePeriod = paying.every(c => perOf(c) === perOf(paying[0])) // různá frekvence plateb se nesčítá
        const price = !paying.length ? 'zahrnuto v nájemném' : samePeriod ? kc(paying.reduce((s, c) => s + rentAtStart(c), 0)) + perOf(paying[0]) : ''
        const who = cs.length === 1 ? (tenants.find(t => t.id === cs[0].tenantId)?.name || 'Neznámý') : `${cs.length} ${cs.length < 5 ? 'smlouvy' : 'smluv'}`
        return (
          <div key={cs[0].id} style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--tone-blue-text)', lineHeight: 1.45 }}>
            🔜 od {cs[0].start}: {who}{price ? ` · ${price}` : ''}
          </div>
        )
      })}
    </div>
  )
}

/**
 * Sekce v detailu předmětu (Přehled): všechny platné i budoucí smlouvy v jednom seznamu se štítkem stavu, klik = detail smlouvy.
 * Nejdřív dnes platné, pak budoucí podle začátku. actions = tlačítko do hlavičky (Změna nájemce).
 */
export function AssetContractsSection({ assetId, onOpen, actions }) {
  const { contracts = [], tenants = [], assets = [], billingGroups = [] } = useApp()
  const future = upcomingAssetContracts(contracts, assetId)
  const current = contracts.filter(c => c.assetId === assetId && isContractOccupying(c) && !isUpcomingContract(c))
  const list = [...current, ...future]
  if (!list.length) return null
  const assetType = assets.find(a => a.id === assetId)?.type
  const count = [
    current.length && `${current.length} ${current.length === 1 ? 'platná' : current.length < 5 ? 'platné' : 'platných'}`,
    future.length && `${future.length} ${future.length < 5 ? 'budoucí' : 'budoucích'}`,
  ].filter(Boolean).join(', ')
  return (
    <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginBottom: 16 }}>
      <SectionHeader icon="👥" tone="blue" title={`Smlouvy (${count})`} actions={actions} />
      {list.map((c, i) => {
        const up = isUpcomingContract(c)
        const st = contractStatus(c)
        const rent = up ? rentAtStart(c) : rentOf(c, getEffectiveValuesToday(c))
        const since = !up && !CONTRACT_ONLY_TYPES.includes(assetType) ? tenancySince(c, contracts) : ''
        return (
          <div key={c.id} onClick={() => onOpen('contract', c.id)}
            style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 118px auto 10px', gap: 12, alignItems: 'center', padding: '10px 16px', cursor: 'pointer', borderTop: i ? '1px solid var(--border)' : 'none', background: up ? 'var(--tone-blue-soft)' : undefined }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tenants.find(t => t.id === c.tenantId)?.name || 'Neznámý'}</div>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text2)' }}>od {c.start || '?'} {c.end ? `do ${c.end}` : 'na dobu neurčitou'}{since && since !== c.start ? ` · v nájmu od ${since}` : ''}</div>
            </div>
            <span><StatusPill kind={st.kind} text={st.text} size="sm" /></span>
            <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', textAlign: 'right' }}>
              {isIncluded(c) ? 'zahrnuto' : kc(rent) + perOf(c)}
              {rent > 0 && contractShowsVat(c, assets, billingGroups) && (
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--price-brutto)' }}>s DPH {(rent * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</div>
              )}
            </span>
            <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--accent)' }}>›</span>
          </div>
        )
      })}
    </div>
  )
}
