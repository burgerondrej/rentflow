import React, { useState, useMemo } from 'react'
import { useApp } from './AppContext.jsx'
import DialogShell from './DialogShell.jsx'
import { SectionHeader } from './UI.jsx'
import { FirmBadge } from './FirmUI.jsx'
import { parseDate, toCzDate, getEffectiveValuesAt, getEffectiveValuesToday, firmOf, contractSubject, isContractBillable, isContractOccupying, ASSET_TYPES } from './utils.js'
import { open as dialogOpen } from '@tauri-apps/api/dialog'
import { readBinaryFile, writeBinaryFile, createDir } from '@tauri-apps/api/fs'
import { appDataDir, join } from '@tauri-apps/api/path'

// ─────────────────────────────────────────
// DODATEK KE SMLOUVĚ NAD SKUPINOU PROSTORŮ (v1.6.3)
// Nájemní smlouva = skupina plateb nájemce (jedna faktura za všechny prostory). Dodatek přidá / odebere / vymění
// prostory a změní nájem, zálohy i kauci. Technicky: odebrané prostory skončí, přidané = nové smlouvy ve skupině,
// změny hodnot = dodatky jednotlivých smluv (applyGroupAmendment v AppContext). Záznam (group_amendments) je historie.
// ─────────────────────────────────────────

const isoToDate = (iso) => { if (!iso) return null; const [y, m, d] = iso.split('-').map(Number); return (y && m && d) ? new Date(y, m - 1, d) : null }
const dateToIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const kc = (v) => `${Math.round(Number(v) || 0).toLocaleString('cs-CZ')}\u00a0Kč`
const sqm = (v) => `${(Math.round((Number(v) || 0) * 10) / 10).toLocaleString('cs-CZ')}\u00a0m²`
const num = (v) => { const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return isNaN(n) ? NaN : n }
export const assetSize = (a) => Number(String(a?.size || '').replace(',', '.').replace(/[^\d.]/g, '')) || 0
const signed = (v, fmt) => v === 0 ? '–' : `${v > 0 ? '+' : '−'}${fmt(Math.abs(v))}`
const parseChanges = (g) => { try { const x = JSON.parse(g.changes || '{}'); return x && typeof x === 'object' ? x : {} } catch { return {} } }
const amendTitle = (g) => (g.number || '').trim() ? `Dodatek č. ${g.number.trim()}` : 'Dodatek'
const numKey = (s) => { const n = parseInt(String(s || '').replace(/\D/g, ''), 10); return isNaN(n) ? -1 : n }

/** Platné smlouvy skupiny (nebo jen smlouva sama, když ve skupině není) k datu. */
export function groupMembersAt(base, contracts, date) {
  const label = (base.groupLabel || '').trim()
  const t = date ? date.getTime() : Date.now()
  const list = label ? contracts.filter(c => (c.groupLabel || '').trim() === label) : [base]
  return list.filter(c => {
    if (c.id !== base.id && !(c.status === 'active' || isContractBillable(c))) return false
    const e = parseDate(c.end)
    return !e || e.getTime() >= t - 86400000 // konec nejdřív den před účinností dodatku
  }).filter(c => c.status === 'active' || isContractOccupying(c))
}

/** Záznamy dodatků jedné nájemní smlouvy (skupina, nebo smlouva mimo skupinu) – i po přejmenování skupiny podle id smluv. */
export function amendmentsForContract(c, groupAmendments = [], contracts = []) {
  if (!c) return []
  const label = (c.groupLabel || '').trim()
  const ids = new Set(label ? contracts.filter(x => (x.groupLabel || '').trim() === label).map(x => x.id) : [c.id])
  return groupAmendments.filter(g => {
    if (g.tenantId !== c.tenantId) return false
    if (label && (g.groupLabel || '') === label) return true
    const ch = parseChanges(g)
    return [...(ch.after || []), ...(ch.before || [])].some(x => ids.has(x.id))
  })
}

const sortAmend = (a, b) => (parseDate(b.effectiveFrom)?.getTime() || 0) - (parseDate(a.effectiveFrom)?.getTime() || 0) || String(b.createdAt).localeCompare(String(a.createdAt))

/** Další číslo dodatku podle evidovaných záznamů ('' = zatím nic evidováno – vyplní uživatel). */
export function nextAmendmentNumber(records) {
  const max = Math.max(-1, ...records.map(g => numKey(g.number)))
  return max >= 0 ? String(max + 1) : ''
}

// ─────────────────────────────────────────
// OKNO DODATKU
// ─────────────────────────────────────────
export function GroupAmendmentDialog({ contract: base, onClose, onDone }) {
  const { contracts = [], assets = [], tenants = [], firms = [], groupAmendments = [], applyGroupAmendment, showToast } = useApp()
  const tenant = tenants.find(t => t.id === base.tenantId)
  const assetOf = (c) => assets.find(a => a.id === c.assetId)
  const firmName = firmOf(contractSubject(base, assets))
  const firm = firms.find(f => f.name === firmName)
  const label = (base.groupLabel || '').trim()
  const records = amendmentsForContract(base, groupAmendments, contracts)
  const monthly = (base.paymentFrequency || 'Měsíčně') === 'Měsíčně'
  const per = monthly ? '/ měs.' : '/ období'

  const [number, setNumber] = useState(() => nextAmendmentNumber(records))
  const [signedIso, setSignedIso] = useState(() => dateToIso(new Date()))
  const [effIso, setEffIso] = useState(() => { const t = new Date(); return dateToIso(new Date(t.getFullYear(), t.getMonth() + 1, 1)) })
  const eff = isoToDate(effIso)
  const members = useMemo(() => groupMembersAt(base, contracts, eff || new Date())
    .sort((a, b) => (assetOf(a)?.unit || '').localeCompare(assetOf(b)?.unit || '', 'cs', { numeric: true })), [contracts, effIso]) // eslint-disable-line react-hooks/exhaustive-deps
  const evAt = (c) => getEffectiveValuesAt(c, eff || new Date())
  const vals0 = (v) => ({ rent: String(Number(v.rent) || 0), deposit: String(Number(v.deposit) || 0), depositWater: String(Number(v.depositWater) || 0), flatFee: String(Number(v.flatFee) || 0) })
  const [rows, setRows] = useState(() => Object.fromEntries(members.map(c => [c.id, { ...vals0(getEffectiveValuesAt(c, eff || new Date())), gone: false }])))
  const rowOf = (c) => rows[c.id] || { ...vals0(evAt(c)), gone: false }
  const setRow = (id, patch) => setRows(prev => ({ ...prev, [id]: { ...(prev[id] || {}), ...patch } }))
  const [added, setAdded] = useState([]) // [{ assetId, rent, deposit, depositWater, flatFee }]
  const [pick, setPick] = useState('')
  const cauceBefore = members.reduce((s, c) => s + (Number(c.cauce) || 0), 0)
  const [cauce, setCauce] = useState(() => String(cauceBefore))
  const [groupName, setGroupName] = useState(() => `${tenant?.name || 'Nájemce'} – prostory`)
  const [note, setNote] = useState('')
  const [file, setFile] = useState(null) // { srcPath, filename, ext }
  const [saving, setSaving] = useState(false)

  const showWater = members.some(c => (Number(evAt(c).depositWater) || 0) > 0)
  const showFlat = members.some(c => (Number(evAt(c).flatFee) || 0) > 0)
  const groupEnd = parseDate(members[0]?.end || base.end)

  // Volné předměty téže firmy k datu účinnosti (do konce smlouvy)
  const freeAssets = useMemo(() => {
    if (!eff) return []
    const memberAssets = new Set(members.map(c => c.assetId))
    const e0 = eff.getTime(), e1 = groupEnd ? groupEnd.getTime() : Infinity
    return assets.filter(a => firmOf(a.subject) === firmName && !memberAssets.has(a.id) && a.status !== 'archived' && !added.some(x => x.assetId === a.id))
      .filter(a => !contracts.some(o => o.assetId === a.id && (o.status === 'active' || isContractBillable(o)) && (() => {
        const os = parseDate(o.start)?.getTime() ?? -Infinity, oe = parseDate(o.end)?.getTime() ?? Infinity
        return os <= e1 && oe >= e0
      })()))
      .sort((x, y) => Object.keys(ASSET_TYPES).indexOf(x.type) - Object.keys(ASSET_TYPES).indexOf(y.type) || (x.unit || '').localeCompare(y.unit || '', 'cs', { numeric: true }))
  }, [assets, contracts, effIso, added, members]) // eslint-disable-line react-hooks/exhaustive-deps

  const addSpace = () => {
    const a = assets.find(x => x.id === pick)
    if (!a) return
    // předvyplnit hodnotami poslední smlouvy na předmětu (jen návrh)
    const last = contracts.filter(o => o.assetId === a.id).sort((p, q) => (parseDate(q.start)?.getTime() || 0) - (parseDate(p.start)?.getTime() || 0))[0]
    const v = last ? getEffectiveValuesToday(last) : { rent: 0, deposit: 0, depositWater: 0, flatFee: 0 }
    setAdded(prev => [...prev, { assetId: a.id, ...vals0(v) }])
    setPick('')
  }

  const pickFile = async () => {
    try {
      const selected = await dialogOpen({ multiple: false, title: 'Vyberte soubor dodatku' })
      if (selected && typeof selected === 'string') {
        const filename = selected.replace(/\\/g, '/').split('/').pop()
        setFile({ srcPath: selected, filename, ext: filename.includes('.') ? filename.split('.').pop().toLowerCase() : 'pdf' })
      }
    } catch (e) { console.error(e) }
  }

  // Souhrn před → po (k datu účinnosti)
  const sumOf = (list) => list.reduce((s, x) => ({ n: s.n + 1, m: s.m + x.m, rent: s.rent + x.rent, dep: s.dep + x.dep }), { n: 0, m: 0, rent: 0, dep: 0 })
  const before = sumOf(members.map(c => { const v = evAt(c); return { m: assetSize(assetOf(c)), rent: Number(v.rent) || 0, dep: (Number(v.deposit) || 0) + (Number(v.depositWater) || 0) + (Number(v.flatFee) || 0) } }))
  const keptRows = members.filter(c => !rowOf(c).gone)
  const removed = members.filter(c => rowOf(c).gone)
  const after = sumOf([
    ...keptRows.map(c => { const r = rowOf(c); return { m: assetSize(assetOf(c)), rent: num(r.rent) || 0, dep: (num(r.deposit) || 0) + (num(r.depositWater) || 0) + (num(r.flatFee) || 0) } }),
    ...added.map(x => ({ m: assetSize(assets.find(a => a.id === x.assetId)), rent: num(x.rent) || 0, dep: (num(x.deposit) || 0) + (num(x.depositWater) || 0) + (num(x.flatFee) || 0) })),
  ])
  const changedVals = keptRows.filter(c => {
    const r = rowOf(c), v = evAt(c)
    return ['rent', 'deposit', 'depositWater', 'flatFee'].some(f => Math.round((num(r[f]) || 0) * 100) !== Math.round((Number(v[f]) || 0) * 100))
  })
  const createGroup = !label && added.length > 0
  const dayBefore = eff ? new Date(eff.getFullYear(), eff.getMonth(), eff.getDate() - 1) : null

  const errors = []
  if (!String(number).trim()) errors.push('Vyplňte číslo dodatku podle smlouvy.')
  if (!eff) errors.push('Zadejte datum účinnosti dodatku.')
  if (eff && members.some(c => { const s = parseDate(c.start); return s && s >= eff })) errors.push('Účinnost musí být po začátku všech smluv (prostorů).')
  if (eff && groupEnd && groupEnd < eff) errors.push('Smlouva končí před účinností dodatku.')
  if (keptRows.length + added.length === 0) errors.push('Musí zůstat aspoň jeden prostor – celý nájem ukončete tlačítkem Ukončit smlouvu.')
  if ([...keptRows.map(rowOf), ...added].some(r => ['rent', 'deposit', 'depositWater', 'flatFee'].some(f => isNaN(num(r[f])) || num(r[f]) < 0))) errors.push('Částky musí být čísla ≥ 0.')
  if (isNaN(num(cauce)) || num(cauce) < 0) errors.push('Kauce musí být číslo ≥ 0.')
  if (createGroup && !groupName.trim()) errors.push('Zadejte název skupiny plateb.')
  if (createGroup && groupName.trim() && contracts.some(c => (c.groupLabel || '').trim() === groupName.trim())) errors.push('Skupina s tímto názvem už existuje – zvolte jiný název.')
  const nothing = removed.length === 0 && added.length === 0 && changedVals.length === 0 && Math.round(num(cauce) || 0) === Math.round(cauceBefore)
  if (nothing) errors.push('Dodatek zatím nic nemění.')
  const dupNumber = String(number).trim() && records.some(g => (g.number || '').trim() === String(number).trim())

  const save = async () => {
    if (errors.length || saving) return
    setSaving(true)
    try {
      let doc = null
      if (file) {
        const docsDir = await join(await appDataDir(), 'rentflow', 'documents')
        await createDir(docsDir, { recursive: true })
        const safeName = `${Date.now()}_${file.filename}`
        await writeBinaryFile(await join(docsDir, safeName), await readBinaryFile(file.srcPath))
        doc = { relatedId: safeName, ext: file.ext, name: `Dodatek č. ${String(number).trim()}${label || createGroup ? ` – ${label || groupName.trim()}` : ''}` }
      }
      const ok = await applyGroupAmendment({
        base, groupLabel: label || (createGroup ? groupName.trim() : ''), createGroup,
        number, signedDate: signedIso ? toCzDate(isoToDate(signedIso)) : '', effective: eff,
        kept: keptRows.map(c => { const r = rowOf(c); return { contract: c, rent: num(r.rent), deposit: num(r.deposit), depositWater: num(r.depositWater), flatFee: num(r.flatFee) } }),
        removed,
        added: added.map(x => ({ asset: assets.find(a => a.id === x.assetId), rent: num(x.rent), deposit: num(x.deposit), depositWater: num(x.depositWater), flatFee: num(x.flatFee) })),
        cauceAfter: num(cauce), note, doc,
      })
      if (ok) {
        showToast(`Dodatek č. ${String(number).trim()} uložen (účinnost ${toCzDate(eff)}).`, 'success')
        onDone ? onDone() : onClose()
      }
    } catch (e) {
      console.error(e)
      showToast('Dodatek se nepodařilo uložit: ' + e)
    } finally { setSaving(false) }
  }

  const lbl = { display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--text2)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.4px' }
  const th = { padding: '6px 8px', fontSize: 10, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', textAlign: 'right', whiteSpace: 'nowrap' }
  const inp = { width: '100%', textAlign: 'right', cursor: 'text', boxSizing: 'border-box', padding: '5px 8px' }
  const dateInp = { width: '100%', textAlign: 'left', cursor: 'pointer', background: 'var(--bg2)', boxSizing: 'border-box' }
  const chip = (tone, text) => <span style={{ fontSize: 10.5, fontWeight: 800, padding: '1px 7px', borderRadius: 999, marginLeft: 6, background: `var(--tone-${tone}-soft)`, color: `var(--tone-${tone}-text)`, border: `1px solid var(--tone-${tone}-border)`, whiteSpace: 'nowrap' }}>{text}</span>
  const moneyCells = (r, onSet, disabled) => (<>
    <td style={{ padding: '6px 8px' }}><input className="btn" style={inp} disabled={disabled} value={r.rent} onChange={e => onSet({ rent: e.target.value })} /></td>
    <td style={{ padding: '6px 8px' }}><input className="btn" style={inp} disabled={disabled} value={r.deposit} onChange={e => onSet({ deposit: e.target.value })} /></td>
    {showWater && <td style={{ padding: '6px 8px' }}><input className="btn" style={inp} disabled={disabled} value={r.depositWater} onChange={e => onSet({ depositWater: e.target.value })} /></td>}
    {showFlat && <td style={{ padding: '6px 8px' }}><input className="btn" style={inp} disabled={disabled} value={r.flatFee} onChange={e => onSet({ flatFee: e.target.value })} /></td>}
  </>)
  const diffCell = (a, b, fmt) => {
    const d = Math.round((b - a) * 10) / 10
    return <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700, color: d === 0 ? 'var(--text3)' : d > 0 ? 'var(--tone-green-text)' : 'var(--tone-red-text)', whiteSpace: 'nowrap' }}>{signed(d, fmt)}</td>
  }
  const plural = (n) => n === 1 ? 'prostor' : n < 5 ? 'prostory' : 'prostorů'

  return (
    <DialogShell icon="📑" tone="violet" title="Dodatek ke smlouvě" width={860} onClose={onClose} busy={saving}
      subtitle={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {firm && <FirmBadge firm={firm} size={18} />}
        <b>{tenant?.name || '—'}</b>{label ? <> · skupina „{label}“</> : <> · {assetOf(base)?.unit || ''}</>}
      </span>}
      footer={<>
        {errors.length > 0 && <div style={{ flex: 1, fontSize: 12, color: 'var(--tone-red-text)', fontWeight: 600 }}>{errors[0]}</div>}
        <button className="btn" onClick={onClose} disabled={saving}>Zrušit</button>
        <button className="btn btn-primary" style={{ opacity: errors.length || saving ? 0.5 : 1 }} onClick={save} disabled={errors.length > 0 || saving}>
          {saving ? '⏳ Ukládám…' : '✓ Uložit dodatek'}
        </button>
      </>}>

      <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 1fr', gap: 12, marginBottom: 16 }}>
        <div>
          <label style={lbl}>Dodatek č. *</label>
          <input className="btn" style={{ ...inp, textAlign: 'center', fontWeight: 800 }} placeholder="např. 4" value={number} onChange={e => setNumber(e.target.value)} />
        </div>
        <div>
          <label style={lbl}>Podepsán dne</label>
          <input type="date" className="btn" style={dateInp} value={signedIso} onChange={e => setSignedIso(e.target.value)} />
        </div>
        <div>
          <label style={lbl}>Účinnost od *</label>
          <input type="date" className="btn" style={dateInp} value={effIso} onChange={e => setEffIso(e.target.value)} />
        </div>
      </div>
      {(records.length === 0 || dupNumber) && (
        <div style={{ fontSize: 12, color: dupNumber ? 'var(--tone-amber-text)' : 'var(--text3)', margin: '-8px 0 14px' }}>
          {dupNumber ? `⚠️ Dodatek č. ${String(number).trim()} už je v historii této smlouvy evidovaný.` : 'Číslo vyplňte podle papírové smlouvy (dřívější dodatky nemusí být v RentFlow evidované).'}
        </div>
      )}

      <label style={lbl}>Prostory po dodatku</label>
      <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', marginBottom: 10 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead style={{ background: 'var(--bg2)' }}>
            <tr>
              <th style={{ ...th, textAlign: 'left' }}>Prostor</th>
              <th style={{ ...th, width: 70 }}>m²</th>
              <th style={{ ...th, width: 120 }}>Nájem {per}</th>
              <th style={{ ...th, width: 120 }}>{showWater ? 'Zálohy energie' : 'Zálohy'}</th>
              {showWater && <th style={{ ...th, width: 110 }}>Zálohy voda</th>}
              {showFlat && <th style={{ ...th, width: 110 }}>Paušál</th>}
              <th style={{ ...th, width: 44 }}></th>
            </tr>
          </thead>
          <tbody>
            {members.map(c => {
              const r = rowOf(c), a = assetOf(c), v = evAt(c)
              const changed = !r.gone && ['rent', 'deposit', 'depositWater', 'flatFee'].some(f => Math.round((num(r[f]) || 0) * 100) !== Math.round((Number(v[f]) || 0) * 100))
              return (
                <tr key={c.id} style={{ borderTop: '1px solid var(--border2)', opacity: r.gone ? 0.6 : 1 }}>
                  <td style={{ padding: '6px 8px' }}>
                    <div style={{ fontWeight: 700, color: 'var(--text)', textDecoration: r.gone ? 'line-through' : 'none', whiteSpace: 'nowrap' }}>
                      {ASSET_TYPES[a?.type]?.icon} {a?.unit || '—'}
                      {r.gone ? chip('red', `končí ${dayBefore ? toCzDate(dayBefore) : ''}`) : changed ? chip('amber', 'změna') : null}
                    </div>
                    {!r.gone && changed && <div style={{ fontSize: 10.5, color: 'var(--text3)' }}>nyní {kc(v.rent)} · zálohy {kc((Number(v.deposit) || 0) + (Number(v.depositWater) || 0))}</div>}
                  </td>
                  <td style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--text2)' }}>{assetSize(a) || '—'}</td>
                  {moneyCells(r, (p) => setRow(c.id, p), r.gone)}
                  <td style={{ padding: '6px 8px', textAlign: 'center' }}>
                    <button type="button" className={`btn btn-sm ${r.gone ? '' : 'btn-tone-red'}`} style={{ padding: '3px 8px' }}
                      title={r.gone ? 'Vrátit prostor' : 'Nájemce prostor opouští'} onClick={() => setRow(c.id, { ...r, gone: !r.gone })}>{r.gone ? '↩' : '✕'}</button>
                  </td>
                </tr>
              )
            })}
            {added.map((x, i) => {
              const a = assets.find(q => q.id === x.assetId)
              return (
                <tr key={x.assetId} style={{ borderTop: '1px solid var(--border2)', background: 'var(--tone-green-soft)' }}>
                  <td style={{ padding: '6px 8px' }}>
                    <div style={{ fontWeight: 700, color: 'var(--text)', whiteSpace: 'nowrap' }}>{ASSET_TYPES[a?.type]?.icon} {a?.unit || '—'}{chip('green', 'nový')}</div>
                    <div style={{ fontSize: 10.5, color: 'var(--text3)' }}>nová smlouva od {eff ? toCzDate(eff) : '…'}</div>
                  </td>
                  <td style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--text2)' }}>{assetSize(a) || '—'}</td>
                  {moneyCells(x, (p) => setAdded(prev => prev.map((y, j) => j === i ? { ...y, ...p } : y)), false)}
                  <td style={{ padding: '6px 8px', textAlign: 'center' }}>
                    <button type="button" className="btn btn-sm" style={{ padding: '3px 8px' }} title="Neodebírat" onClick={() => setAdded(prev => prev.filter((_, j) => j !== i))}>✕</button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <select className="btn" style={{ flex: 1, textAlign: 'left' }} value={pick} onChange={e => setPick(e.target.value)}>
          <option value="">{freeAssets.length ? `Vyberte volný prostor ${firmName} k ${eff ? toCzDate(eff) : ''}…` : `Žádný volný prostor ${firmName} k datu účinnosti`}</option>
          {Object.keys(ASSET_TYPES).filter(tp => freeAssets.some(a => a.type === tp)).map(tp => (
            <optgroup key={tp} label={`${ASSET_TYPES[tp].icon} ${ASSET_TYPES[tp].label}`}>
              {freeAssets.filter(a => a.type === tp).map(a => <option key={a.id} value={a.id}>{a.unit}{assetSize(a) ? ` · ${sqm(assetSize(a))}` : ''}</option>)}
            </optgroup>
          ))}
        </select>
        <button type="button" className="btn btn-tone-green" style={{ fontWeight: 700, whiteSpace: 'nowrap' }} disabled={!pick} onClick={addSpace}>＋ Přidat prostor</button>
      </div>

      {createGroup && (
        <div style={{ marginBottom: 16, padding: '10px 12px', background: 'var(--tone-blue-soft)', border: '1px solid var(--tone-blue-border)', borderRadius: 10 }}>
          <label style={lbl}>Název skupiny plateb (jedna faktura za všechny prostory) *</label>
          <input className="btn" style={{ ...inp, textAlign: 'left' }} value={groupName} onChange={e => setGroupName(e.target.value)} />
          <div style={{ fontSize: 11.5, color: 'var(--text2)', marginTop: 6 }}>Smlouva {assetOf(base)?.unit} se k {dayBefore ? toCzDate(dayBefore) : '…'} ukončí a naváže novou smlouvou ve skupině – dosavadní platby zůstanou u ní.</div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 16 }}>
        <div>
          <label style={lbl}>Kauce (celá smlouva)</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 13, color: 'var(--text2)', whiteSpace: 'nowrap' }}>{kc(cauceBefore)} →</span>
            <input className="btn" style={inp} value={cauce} onChange={e => setCauce(e.target.value)} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 4 }}>Obvykle beze změny. Při odchodu z prostoru se nevypořádává – přejde na {added.length ? 'nový' : 'ponechaný'} prostor.</div>
        </div>
        <div>
          <label style={lbl}>Soubor dodatku</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn" style={{ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onClick={pickFile}>📎 {file ? file.filename : 'Vybrat soubor…'}</button>
            {file && <button type="button" className="btn btn-sm" onClick={() => setFile(null)} title="Odebrat soubor">✕</button>}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 4 }}>Přiloží se ke všem dotčeným smlouvám (Dokumenty, typ „Dodatek k NS“).</div>
        </div>
      </div>

      <label style={lbl}>Poznámka</label>
      <input className="btn" style={{ ...inp, textAlign: 'left', marginBottom: 16 }} placeholder="Např. výměna skladu za větší" value={note} onChange={e => setNote(e.target.value)} />

      <div style={{ border: '1.5px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{ padding: '7px 12px', background: 'var(--bg2)', fontSize: 11, fontWeight: 800, color: 'var(--text2)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Souhrn k {eff ? toCzDate(eff) : '…'}</div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr><th style={{ ...th, textAlign: 'left' }}></th><th style={th}>Před</th><th style={th}>Po</th><th style={th}>Rozdíl</th></tr></thead>
          <tbody>
            {[
              ['Počet prostorů', before.n, after.n, (v) => String(v)],
              ['Plocha', before.m, after.m, sqm],
              [`Nájem ${per}`, before.rent, after.rent, kc],
              [`Zálohy${showFlat ? ' a paušál' : ''} ${per}`, before.dep, after.dep, kc],
              [`Celkem ${per}`, before.rent + before.dep, after.rent + after.dep, kc],
            ].map(([t, a, b, fmt], i) => (
              <tr key={t} style={{ borderTop: '1px solid var(--border2)', fontWeight: i === 4 ? 800 : 400 }}>
                <td style={{ padding: '6px 10px', color: 'var(--text)' }}>{t}</td>
                <td style={{ padding: '6px 10px', textAlign: 'right', color: 'var(--text2)', whiteSpace: 'nowrap' }}>{fmt(a)}</td>
                <td style={{ padding: '6px 10px', textAlign: 'right', color: 'var(--text)', whiteSpace: 'nowrap' }}>{fmt(b)}</td>
                {diffCell(a, b, fmt)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 10, lineHeight: 1.55 }}>
        ℹ️ Po uložení (nejdřív záloha): {[
          ...removed.map(c => `${assetOf(c)?.unit} skončí ${dayBefore ? toCzDate(dayBefore) : ''}`),
          ...(createGroup ? [] : changedVals.map(c => `${assetOf(c)?.unit}: dodatek od ${eff ? toCzDate(eff) : ''}`)),
          ...(createGroup ? [`${assetOf(base)?.unit}: navazující smlouva ve skupině`] : []),
          ...added.map(x => `nová smlouva ${assets.find(a => a.id === x.assetId)?.unit}`),
        ].join(' · ') || 'jen změna kauce'}. Výsledek: {after.n} {plural(after.n)}.
      </div>
    </DialogShell>
  )
}

// ─────────────────────────────────────────
// HISTORIE – „Vývoj nájemní smlouvy“ (detail nájemce, detail smlouvy)
// ─────────────────────────────────────────
function EditRecordDialog({ record, onClose }) {
  const { updateGroupAmendment } = useApp()
  const [number, setNumber] = useState(record.number || '')
  const [signedDate, setSignedDate] = useState(record.signedDate || '')
  const [note, setNote] = useState(record.note || '')
  const lbl = { display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--text2)', margin: '10px 0 6px', textTransform: 'uppercase', letterSpacing: '0.4px' }
  const inp = { width: '100%', textAlign: 'left', cursor: 'text', boxSizing: 'border-box' }
  const save = async () => { if (!number.trim()) return; const ok = await updateGroupAmendment({ ...record, number: number.trim(), signedDate: signedDate.trim(), note: note.trim() }); if (ok) onClose() }
  return (
    <DialogShell icon="✏️" tone="violet" title={`Upravit záznam – ${amendTitle(record)}`} width={440} onClose={onClose} zIndex={2100}
      footer={<><button className="btn" onClick={onClose}>Zrušit</button><button className="btn btn-primary" disabled={!number.trim()} onClick={save}>✓ Uložit</button></>}>
      <div style={{ fontSize: 12.5, color: 'var(--text2)' }}>Mění se jen údaje v historii – smlouvy, dodatky prostorů ani platby se nemění.</div>
      <label style={lbl}>Dodatek č.</label>
      <input className="btn" style={inp} value={number} onChange={e => setNumber(e.target.value)} />
      <label style={lbl}>Podepsán dne (D. M. RRRR)</label>
      <input className="btn" style={inp} value={signedDate} onChange={e => setSignedDate(e.target.value)} />
      <label style={lbl}>Poznámka</label>
      <input className="btn" style={inp} value={note} onChange={e => setNote(e.target.value)} />
    </DialogShell>
  )
}

/** Sekce „Vývoj nájemní smlouvy“ pro jednu nájemní smlouvu (skupinu). contract = libovolný člen. */
export function GroupAmendmentHistory({ contract, records, onOpen, onNew, style }) {
  const { contracts = [], assets = [], firms = [], isReadOnly, deleteGroupAmendment, confirmAction } = useApp()
  const [edit, setEdit] = useState(null)
  if (!contract || !records.length) return null
  const sorted = [...records].sort(sortAmend)
  const label = (contract.groupLabel || '').trim()
  const firm = firms.find(f => f.name === firmOf(contractSubject(contract, assets)))
  const assetOf = (c) => assets.find(a => a.id === c.assetId)
  const monthly = (contract.paymentFrequency || 'Měsíčně') === 'Měsíčně'
  const per = monthly ? '/ měs.' : '/ období'
  // aktuální stav – živě ze smluv (dnes platné, navazující od budoucna ne)
  const now = label ? contracts.filter(c => (c.groupLabel || '').trim() === label && isContractOccupying(c)) : [contract]
  const today = new Date()
  const cur = now.filter(c => { const s = parseDate(c.start); return !s || s <= today })
  const curSum = cur.reduce((s, c) => { const v = getEffectiveValuesToday(c); return { m: s.m + assetSize(assetOf(c)), rent: s.rent + (Number(v.rent) || 0), dep: s.dep + (Number(v.deposit) || 0) + (Number(v.depositWater) || 0) + (Number(v.flatFee) || 0), cauce: s.cauce + (Number(c.cauce) || 0) } }, { m: 0, rent: 0, dep: 0, cauce: 0 })
  const tot = (list = []) => list.reduce((s, x) => ({ m: s.m + (Number(x.size) || 0), rent: s.rent + (Number(x.rent) || 0), dep: s.dep + (Number(x.deposit) || 0) + (Number(x.depositWater) || 0) + (Number(x.flatFee) || 0) }), { m: 0, rent: 0, dep: 0 })
  const oldest = sorted[sorted.length - 1]
  const oldestCh = parseChanges(oldest)

  const chip = (tone, text, onClick, key) => (
    <span key={key} onClick={onClick} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 700, padding: '2px 9px', borderRadius: 999, margin: '0 6px 5px 0',
      background: `var(--tone-${tone}-soft)`, color: `var(--tone-${tone}-text)`, border: `1px solid var(--tone-${tone}-border)`, cursor: onClick ? 'pointer' : 'default', whiteSpace: 'nowrap' }}>{text}</span>
  )
  const open = (id) => (onOpen && contracts.some(c => c.id === id)) ? () => onOpen('contract', id) : undefined
  const small = { fontSize: 11.5, color: 'var(--text3)' }
  const tile = (k, v) => (
    <div style={{ background: 'var(--bg2)', border: '1px solid var(--border2)', borderRadius: 8, padding: '7px 10px' }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.3px' }}>{k}</div>
      <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap' }}>{v}</div>
    </div>
  )

  return (
    <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginBottom: 16, ...style }}>
      <SectionHeader icon="📑" tone="violet" title="Vývoj nájemní smlouvy"
        meta={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>{firm && <FirmBadge firm={firm} size={18} />}{label ? `skupina „${label}“` : (assetOf(contract)?.unit || '')} · {sorted.length} {sorted.length === 1 ? 'dodatek' : sorted.length < 5 ? 'dodatky' : 'dodatků'}</span>}
        actions={!isReadOnly && onNew && cur.length > 0 && <button className="btn btn-sm btn-tone-violet" style={{ fontWeight: 700 }} onClick={() => onNew(cur[0])}>📑 Nový dodatek</button>} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, padding: '10px 16px 6px' }}>
        {tile('Prostory', `${cur.length} · ${sqm(curSum.m)}`)}
        {tile(`Nájem ${per}`, kc(curSum.rent))}
        {tile(`Zálohy${cur.some(c => (Number(getEffectiveValuesToday(c).flatFee) || 0) > 0) ? ' a paušál' : ''} ${per}`, kc(curSum.dep))}
        {tile('Kauce', kc(curSum.cauce))}
      </div>
      <div style={{ ...small, padding: '0 16px 10px' }}>Aktuálně: {cur.map(c => assetOf(c)?.unit || '?').join(' · ') || '—'}
        {(() => {
          const nx = sorted.find(g => (parseDate(g.effectiveFrom)?.getTime() || 0) > today.getTime())
          if (!nx) return null
          const ch = parseChanges(nx)
          return <span style={{ color: 'var(--tone-violet-text)', fontWeight: 700 }}> · od {nx.effectiveFrom} ({amendTitle(nx).toLowerCase()}): {(ch.after || []).map(x => x.unit).join(' · ')}</span>
        })()}
      </div>

      {sorted.map((g, idx) => {
        const ch = parseChanges(g)
        const b = tot(ch.before), a = tot(ch.after)
        const removedSnaps = (ch.before || []).filter(x => (ch.removed || []).includes(x.id))
        const addedSnaps = (ch.after || []).filter(x => x.kind === 'added')
        const changedSnaps = (ch.after || []).filter(x => x.kind === 'changed' || x.kind === 'continued')
        const dm = Math.round((a.m - b.m) * 10) / 10, dr = Math.round(a.rent - b.rent), dd = Math.round(a.dep - b.dep)
        return (
          <div key={g.id} style={{ display: 'grid', gridTemplateColumns: '120px minmax(0, 1fr) 170px', gap: 12, padding: '11px 16px', borderTop: '1px solid var(--border)', background: idx === 0 ? 'var(--tone-violet-soft)' : 'transparent' }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--text)' }}>{amendTitle(g)}</div>
              <div style={small}>od {g.effectiveFrom}</div>
              {g.signedDate && <div style={small}>podepsán {g.signedDate}</div>}
              {!isReadOnly && (
                <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                  <button className="btn btn-sm" style={{ padding: '1px 7px', fontSize: 11 }} title="Upravit číslo, datum podpisu, poznámku" onClick={() => setEdit(g)}>✏️</button>
                  <button className="btn btn-sm" style={{ padding: '1px 7px', fontSize: 11 }} title="Smazat záznam z historie"
                    onClick={() => confirmAction({ title: `Smazat záznam – ${amendTitle(g)}?`, danger: true, okLabel: 'Smazat záznam',
                      text: 'Smaže se jen záznam v historii nájemní smlouvy. Smlouvy, dodatky prostorů, kauce ani platby se nezmění.',
                      onOk: () => deleteGroupAmendment(g.id) })}>🗑</button>
                </div>
              )}
            </div>
            <div>
              {removedSnaps.map(x => chip('red', `− ${x.unit}${x.size ? ` · ${sqm(x.size)}` : ''}`, open(x.id), 'r' + x.id))}
              {addedSnaps.map(x => chip('green', `+ ${x.unit}${x.size ? ` · ${sqm(x.size)}` : ''}`, open(x.id), 'a' + x.id))}
              {changedSnaps.map(x => {
                const was = (ch.before || []).find(y => y.id === x.id || y.id === x.from) || {}
                const parts = []
                if (Math.round(was.rent || 0) !== Math.round(x.rent || 0)) parts.push(`nájem ${kc(was.rent)} → ${kc(x.rent)}`)
                const wd = (was.deposit || 0) + (was.depositWater || 0) + (was.flatFee || 0), xd = (x.deposit || 0) + (x.depositWater || 0) + (x.flatFee || 0)
                if (Math.round(wd) !== Math.round(xd)) parts.push(`zálohy ${kc(wd)} → ${kc(xd)}`)
                return parts.length ? chip('amber', `${x.unit}: ${parts.join(', ')}`, open(x.id), 'c' + x.id) : null
              })}
              {ch.groupCreated && chip('gray', '🔗 nová skupina plateb (jedna faktura)', undefined, 'g')}
              {Math.round(g.cauceBefore) !== Math.round(g.cauceAfter) && chip('blue', `Kauce ${kc(g.cauceBefore)} → ${kc(g.cauceAfter)}`, undefined, 'k')}
              {(ch.docName || g.note) && <div style={small}>{ch.docName ? `📎 ${ch.docName}` : ''}{ch.docName && g.note ? ' · ' : ''}{g.note}</div>}
            </div>
            <div style={{ textAlign: 'right', fontSize: 13 }}>
              {(dm || dr) ? <div style={{ fontWeight: 800, color: (dr || dm) > 0 ? 'var(--tone-green-text)' : 'var(--tone-red-text)', whiteSpace: 'nowrap' }}>{[dm ? signed(dm, sqm) : null, dr ? signed(dr, kc) : null].filter(Boolean).join(' · ')}</div>
                : <div style={{ color: 'var(--text3)' }}>nájem beze změny</div>}
              {dd !== 0 && <div style={small}>zálohy {signed(dd, kc)}</div>}
              <div style={small}>celkem {kc(a.rent + a.dep)} {per}</div>
            </div>
          </div>
        )
      })}

      {(oldestCh.before || []).length > 0 && (() => {
        const b = tot(oldestCh.before)
        return (
          <div style={{ display: 'grid', gridTemplateColumns: '120px minmax(0, 1fr) 170px', gap: 12, padding: '11px 16px', borderTop: '1px solid var(--border)' }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--text)' }}>Výchozí stav</div>
              <div style={small}>před {amendTitle(oldest).replace('Dodatek', 'dodatkem')}</div>
            </div>
            <div>{oldestCh.before.map(x => chip('gray', `${x.unit}${x.size ? ` · ${sqm(x.size)}` : ''}`, open(x.id), 'b' + x.id))}
              {oldest.cauceBefore > 0 && <div style={small}>kauce {kc(oldest.cauceBefore)}</div>}
            </div>
            <div style={{ textAlign: 'right', fontSize: 13 }}>
              <div style={{ fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap' }}>{sqm(b.m)} · {kc(b.rent)}</div>
              <div style={small}>zálohy {kc(b.dep)}</div>
              <div style={small}>celkem {kc(b.rent + b.dep)} {per}</div>
            </div>
          </div>
        )
      })()}
      {edit && <EditRecordDialog record={edit} onClose={() => setEdit(null)} />}
    </div>
  )
}

/** Všechny nájemní smlouvy nájemce s evidovanými dodatky: [{ contract (zástupce), records }] */
export function tenantAmendmentGroups(tenantId, groupAmendments = [], contracts = []) {
  const mine = groupAmendments.filter(g => g.tenantId === tenantId)
  const out = []
  const used = new Set()
  mine.forEach(g => {
    if (used.has(g.id)) return
    const ch = parseChanges(g)
    const ids = [...(ch.after || []), ...(ch.before || [])].map(x => x.id)
    // zástupce: dnes platný člen, jinak libovolná smlouva ze záznamu
    const cands = contracts.filter(c => ids.includes(c.id) || ((g.groupLabel || '') && (c.groupLabel || '').trim() === g.groupLabel && c.tenantId === tenantId))
    const rep = cands.find(c => isContractOccupying(c) && c.groupLabel) || cands.find(c => isContractOccupying(c)) || cands[0]
    if (!rep) return
    const records = amendmentsForContract(rep, mine, contracts)
    records.forEach(r => used.add(r.id))
    if (!records.some(r => r.id === g.id)) { used.add(g.id); records.push(g) }
    out.push({ contract: rep, records })
  })
  return out
}
