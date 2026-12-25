// ─────────────────────────────────────────
// KLÁVESOVÉ ZKRATKY
// Ctrl+N → událost 'rf-new' (App.jsx ji vyšle), obrazovka otevře svůj formulář „Nový …“.
// ─────────────────────────────────────────
import { useEffect, useRef } from 'react'
import { isDialogOpen } from './DialogShell.jsx'

/** Je otevřený dialog nebo detail (zkratky obrazovky se pak ignorují)? */
export function isOverlayOpen() {
  return isDialogOpen() || !!document.querySelector('.modal-backdrop')
}

/** Píše uživatel do pole? (šipky / zkratky se pak nesmí chytat) */
export function isTyping() {
  const el = document.activeElement
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

/** Obrazovka reaguje na Ctrl+N (handler = otevřít formulář „Nový …“). */
export function useNewShortcut(handler) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const fn = () => ref.current && ref.current()
    window.addEventListener('rf-new', fn)
    return () => window.removeEventListener('rf-new', fn)
  }, [])
}

// Filtr Plateb předaný z jiné obrazovky (karta firmy → „po splatnosti“). Čte se při otevření Plateb, maže po připojení.
let pendingPayFilter = null
export const setPaymentsFilterOnOpen = (v) => { pendingPayFilter = v }
export const peekPaymentsFilter = () => pendingPayFilter
export const clearPaymentsFilter = () => { pendingPayFilter = null }

// Filtr Smluv („končí do 30 dní“) předaný z menu – i když jsou Smlouvy už otevřené (událost rf-contracts-filter)
let pendingContractsFilter = null
export const requestContractsFilter = (v) => { pendingContractsFilter = v; window.dispatchEvent(new CustomEvent('rf-contracts-filter', { detail: v })) }
export const peekContractsFilter = () => pendingContractsFilter
export const clearContractsFilter = () => { pendingContractsFilter = null }

// Akce, kterou má detail smlouvy po otevření rovnou nabídnout (Dashboard → Smlouvy, které skončily): 'end' | 'renew' | 'extend'
let pendingContractAction = null
export const requestContractAction = (contractId, action) => { pendingContractAction = { contractId, action } }
export const takeContractAction = (contractId) => {
  const a = pendingContractAction
  pendingContractAction = null
  return a && a.contractId === contractId ? a.action : null
}

// 📍 Na půdorysu: předmět ke zvýraznění v Půdorysech (App.jsx zavře detaily a přepne obrazovku, Půdorysy si ho vyzvednou)
let pendingFloorFocus = null
export const requestFloorPlanFocus = (assetId) => { pendingFloorFocus = assetId; window.dispatchEvent(new CustomEvent('rf-floorplan-focus', { detail: assetId })) }
export const peekFloorPlanFocus = () => pendingFloorFocus
export const clearFloorPlanFocus = () => { pendingFloorFocus = null }
