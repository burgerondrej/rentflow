import React, { useState, useEffect, useRef } from 'react'
import { useApp } from './AppContext.jsx'
import { NotesSection, notesOf } from './NotesUI.jsx'
import { currentTerm, getEffectiveValuesToday, getCurrentAssetContract, currentAssetContracts, ASSET_TYPES, assetTypeOfSection, getMonthRent, getPeriodMonthKeys, firmOf, firmColors, tenantRentsByFirm, contractSubject, isContractBillable, isContractInMonth, isContractOccupying, assetTypeStyle, parseDate, overdueDays, tenantSaldo, depositMonths, getLastPayDate, setLastPayDate, todayIso, contractMonthStatus, groupMonthStatus, getMonthDeposits, PERIOD_LEN, DUE_PREPAID, dueDateFor, tenantPaymentDiscipline, getEffectiveValuesAt, tenancySince, rentIncreaseLock, contractDebt, contractVatPayer, contractShowsVat, CONTRACT_ONLY_TYPES, assetFreeSince } from './utils.js'
import ConfirmDialog from './ConfirmDialog.jsx'
import RenewContractsDialog from './RenewContractsDialog.jsx'
import { GroupAmendmentDialog, GroupAmendmentHistory, amendmentsForContract, tenantAmendmentGroups } from './GroupAmendmentUI.jsx'
import ChangeTenantDialog from './ChangeTenantDialog.jsx'
import ContractHistory from './ContractHistory.jsx'
import DialogShell, { isDialogOpen } from './DialogShell.jsx'
import { requestFloorPlanFocus } from './shortcuts.js'
import { ContractTimeline, ContractRentBreakdown } from './ContractInsights.jsx'
import QuickEditDialog from './QuickEditDialog.jsx'
import DocumentEditDialog from './DocumentEditDialog.jsx'
import { SectionHeader, Segmented, EmptyState, PayAmountHint, partiesLabel, prefersReducedMotion } from './UI.jsx'
import TenantTimeline from './TenantTimeline.jsx'
import AssetRentHistory from './AssetRentHistory.jsx'
import { FirmBadge, FirmRentSummary } from './FirmUI.jsx'
import { open as dialogOpen } from '@tauri-apps/api/dialog'
import { readBinaryFile, writeBinaryFile, createDir } from '@tauri-apps/api/fs'
import { appDataDir, join } from '@tauri-apps/api/path'
import { open as shellOpen } from '@tauri-apps/api/shell'
import { CauceSettleFields, CauceSettleDialog, cauceInfo, settlementFromChoice, tenantDebtForContract, TenantDebtNotice, fmtKc } from './CauceUI.jsx'
import { DebtNoteLine, DebtNoteDialog, findDebtNote } from './DebtNoteUI.jsx'
import MeterReadings from './MeterUI.jsx'
import { StatusPill, contractStatus } from './StatusUI.jsx'


const TYPE_META = {
  tenant:      { headerClass: 'modal-header-tenant',   icon: '👤', label: 'Karta nájemce' },
  residential: { headerClass: 'modal-header-residential', icon: '🏠', label: 'Bytová jednotka' },
  commercial:  { headerClass: 'modal-header-commercial',  icon: '🏢', label: 'Komerční prostor' },
  ads:         { headerClass: 'modal-header-ads',        icon: '📢', label: 'Reklamní plocha' },
  parking:     { headerClass: 'modal-header-parking',    icon: '🅿️', label: 'Parkovací místo' },
  land:        { headerClass: 'modal-header-land',       icon: '🌳', label: 'Pozemek / plocha' },
  vehicle:     { headerClass: 'modal-header-vehicle',    icon: '🚗', label: 'Auto' },
  service:     { headerClass: 'modal-header-service',    icon: '🤝', label: 'Servisní smlouva' },
  ostatni:     { headerClass: 'modal-header-ostatni',    icon: '📋', label: 'Ostatní' },
  contract:    { headerClass: 'modal-header-contract',   icon: '📄', label: 'Detail smlouvy' },
}

// Pořadí záložek všech detailů – směr posunu obsahu při přepnutí záložky
const DETAIL_TAB_ORDER = ['overview', 'contracts', 'payments', 'amendments', 'docs', 'history']

export default function DetailPanel({ type, id, onClose, onCloseAll, onOpen, initialTab, onTabChange, backLabel, morphCloseReady }) {
  const { tenants = [], assets = [], contracts = [], documents = [], payments = [], updateTenant, updateAsset, moveAsset, confirmAction, updateContract, addDocument, deleteDocument, addPayment, deletePayment, removePayments, cauceSettlements = [], saveCauceSettlement, meterReadings = [], addMeterReading, deleteMeterReading, debtNotes = [], notes = [], deleteTenant, deleteAsset, deleteContract, archiveTenant, archiveAsset, archiveContract, addAsset, addAmendment, updateAmendment, deleteAmendment, isReadOnly, subjectData = [], subjects = [], subjectGroups = [], billingGroups = [], firms = [], getFirm, theme, groupLabelConflict, parkingBillingOptions = [], adsBillingOptions = [], showToast, floorPlans = [], groupAmendments = [] } = useApp()

  const SEP = ' – '
  const PREDEFINED_TAGS = [
    // Sekce z bytových a komerčních subjektů (adresy/typy bez firemního prefixu)
    ...subjectData.filter(s => s.assetType === 'residential' || s.assetType === 'commercial')
      .map(s => s.name.includes(SEP) ? s.name.split(SEP).slice(1).join(SEP) : null)
      .filter(Boolean),
    // Skupiny pronajímatelů
    ...subjectGroups,
    // Konkrétní subjekty ads/parking s DPH (pro tagování)
    ...subjectData.filter(s => (s.assetType === 'ads' || s.assetType === 'parking') && s.isVatPayer).map(s => s.name),
    // Generické tagy
    'Byt', 'Kancelář', 'Obchod', 'Sklad', 'Parkovací staní',
  ]
  
  const [isEditing, setIsEditing] = useState(false)
  const [formData, setFormData] = useState({})
  const [customTagInput, setCustomTagInput] = useState('')
  const [confirmDialog, setConfirmDialog] = useState(null)
  // initialTab = záložka při návratu o krok zpět (zásobník detailů v App.jsx); změny se hlásí přes onTabChange
  const [contractTab, setContractTab] = useState(() => (type === 'contract' && initialTab) || 'overview') // záložka detailu smlouvy
  const [assetTab, setAssetTab] = useState(() => (type === 'asset' && initialTab) || 'overview')          // záložka detailu předmětu
  const [tenantTab, setTenantTab] = useState(() => (type === 'tenant' && initialTab) || 'overview')       // záložka detailu nájemce
  // Přepnutí záložky: obsah pod záložkami (sourozenci .rf-tabs-head) přijede ze strany podle směru
  const detailCardRef = useRef(null)
  const activeDetailTab = type === 'contract' ? contractTab : type === 'asset' ? assetTab : tenantTab
  const prevDetailTabRef = useRef(activeDetailTab)
  useEffect(() => {
    const prev = prevDetailTabRef.current
    prevDetailTabRef.current = activeDetailTab
    if (prev === activeDetailTab || prefersReducedMotion()) return
    const head = detailCardRef.current && detailCardRef.current.querySelector('.rf-tabs-head')
    if (!head || !head.animate) return
    const dir = DETAIL_TAB_ORDER.indexOf(activeDetailTab) >= DETAIL_TAB_ORDER.indexOf(prev) ? 1 : -1
    let el = head.nextElementSibling, i = 0
    while (el) {
      el.animate([{ opacity: 0, transform: `translateX(${dir * 48}px)` }, { opacity: 1, transform: 'none' }],
        { duration: 380, delay: Math.min(i, 6) * 35, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' })
      el = el.nextElementSibling; i++
    }
  }, [activeDetailTab])
  const firstIdRef = useRef(id)
  useEffect(() => {
    if (firstIdRef.current === id) return
    firstIdRef.current = id
    setContractTab('overview'); setAssetTab('overview'); setTenantTab('overview')
  }, [id])
  useEffect(() => {
    if (onTabChange) onTabChange(type === 'contract' ? contractTab : type === 'asset' ? assetTab : tenantTab)
  }, [type, contractTab, assetTab, tenantTab])
  const terminateDateRef = useRef('') // datum ukončení smlouvy z ConfirmDialogu
  const cauceChoiceRef = useRef({ mode: 'return', offset: '' }) // vypořádání kauce v ConfirmDialogu ukončení
  const [noteFor, setNoteFor] = useState(null) // { tenantId, firm, tenantName } – poznámka k dlužníkovi
  const [cauceFor, setCauceFor] = useState(null) // smlouva – dialog vypořádání kauce
  const [renewFor, setRenewFor] = useState(null) // smlouva, ze které se zakládají navazující smlouvy
  const [amendFor, setAmendFor] = useState(null) // dodatek ke smlouvě nad skupinou prostorů (v1.6.3)
  const [changeFor, setChangeFor] = useState(null) // smlouva, u které se mění nájemce (předávka předmětu)
  const [saldoPay, setSaldoPay] = useState(null) // { it, amount, date, note } – úhrada dlužného měsíce ze salda
  const [closing, setClosing] = useState(false)

  const [docForm, setDocForm] = useState(false)
  const [docName, setDocName] = useState('')
  const [docCategory, setDocCategory] = useState('Smlouva')
  const [pickedFile, setPickedFile] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [payForm, setPayForm] = useState(false)
  const [payAmount, setPayAmount] = useState('')
  const [payMonth, setPayMonth] = useState('') // "RRRR-MM" – za který měsíc platba je (ne datum úhrady)
  const [payType, setPayType] = useState('rent') // rent | deposit
  const [payDate, setPayDate] = useState('')
  const [amendForm, setAmendForm] = useState(false)
  const [editDoc, setEditDoc] = useState(null) // úprava dokumentu (název, kategorie, poznámka)
  const [quickEdit, setQuickEdit] = useState(null) // rychlá úprava jednoho údaje smlouvy (QuickEditDialog)
  const [amendData, setAmendData] = useState({ id: '', effectiveFrom: '', rent: '', deposit: '', depositWater: '', flatFee: '', parking: '', note: '', termOn: false, termFrom: '', termTo: '' })
  const [depYear, setDepYear] = useState(() => new Date().getFullYear())
  const [settleEdit, setSettleEdit] = useState(null) // { type: 'doplatek'|'preplatek', amount } – vyúčtování záloh za depYear

  // Helper: vrátí platné finanční hodnoty smlouvy k dnešnímu datu (respektuje amendments)
  // Přesunuto do src/utils.js jako getEffectiveValuesToday — používáme aliasem pro zpětnou kompatibilitu
  const effectiveToday = (c) => getEffectiveValuesToday(c)

  // Esc to close
  useEffect(() => {
    const handler = (e) => { if (e.key === 'Escape' && !isDialogOpen()) handleClose() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const handleClose = () => {
    if (morphCloseReady && morphCloseReady()) { onClose(); return } // zavření „zpět do karty“ řídí App
    setClosing(true)
    setTimeout(() => onClose(), 160)
  }
  // Klik mimo okno = zavřít všechny detaily (Esc / ✕ = o krok zpět)
  const handleCloseAll = () => {
    if (morphCloseReady && morphCloseReady()) { (onCloseAll || onClose)(); return }
    setClosing(true)
    setTimeout(() => (onCloseAll || onClose)(), 160)
  }

  useEffect(() => {
    setIsEditing(false)
    setFormData({})
    setCustomTagInput('')
    setDocForm(false)
    setDocName('')
    setPayForm(false)
    setPayAmount('')
    setPayDate(getLastPayDate()) // naposledy použité datum úhrady (zápis podle výpisu), jinak dnešek
  }, [id, type])

  const handleAddTag = (tagToAdd) => {
    const trimmed = tagToAdd.trim()
    if (!trimmed) return
    if (!formData.tags.includes(trimmed)) {
      setFormData(prev => ({ ...prev, tags: [...prev.tags, trimmed] }))
    }
    setCustomTagInput('')
  }

  const handleRemoveTag = (tagToRemove) => {
    setFormData(prev => ({ ...prev, tags: prev.tags.filter(t => t !== tagToRemove) }))
  }

  // --- SPOLEČNÁ FUNKCE PRO DOKUMENTY ---
  const processFilePath = async (filePath) => {
    if (!filePath || typeof filePath !== 'string') return
    const parts = filePath.replace(/\\/g, '/').split('/')
    const filename = parts[parts.length - 1]
    const ext = filename.includes('.') ? filename.split('.').pop().toLowerCase() : 'pdf'
    setPickedFile({ srcPath: filePath, filename, ext })
    if (!docName) setDocName(filename.replace(/\.[^.]+$/, ''))
  }

  const handlePickFile = async () => {
    try {
      const selected = await dialogOpen({ multiple: false, title: 'Vyberte soubor' })
      if (selected && typeof selected === 'string') await processFilePath(selected)
    } catch (e) { console.error(e) }
  }

  const handleDrop = async (e) => {
    e.preventDefault()
    const files = e.dataTransfer?.files
    if (files && files.length > 0) {
      const file = files[0]
      const filePath = file.path || null
      if (filePath) {
        await processFilePath(filePath)
      } else {
        const reader = new FileReader()
        reader.onload = (ev) => {
          const filename = file.name
          const ext = filename.includes('.') ? filename.split('.').pop().toLowerCase() : 'pdf'
          setPickedFile({ srcPath: null, filename, ext, arrayBuffer: ev.target.result })
          if (!docName) setDocName(filename.replace(/\.[^.]+$/, ''))
        }
        reader.readAsArrayBuffer(file)
      }
    }
  }

  const handleAddDoc = async (defaultSubject) => {
    if (!pickedFile) return
    setUploading(true)
    try {
      const appData = await appDataDir()
      const docsDir = await join(appData, 'rentflow', 'documents')
      await createDir(docsDir, { recursive: true })
      const safeName = `${Date.now()}_${pickedFile.filename}`
      const destPath = await join(docsDir, safeName)
      let content
      if (pickedFile.srcPath) {
        content = await readBinaryFile(pickedFile.srcPath)
      } else if (pickedFile.arrayBuffer) {
        content = new Uint8Array(pickedFile.arrayBuffer)
      }
      await writeBinaryFile(destPath, content)
      addDocument({
        name: docName || pickedFile.filename.replace(/\.[^.]+$/, ''),
        type: docCategory,
        subject: defaultSubject || 'Neznámá firma',
        ext: pickedFile.ext,
        relatedId: safeName,
        relatedType: 'file',
        contractLinkId: id,
        contractLinkType: type
      })
      setDocName('')
      setPickedFile(null)
      setDocForm(false)
    } catch (e) {
      console.error(e)
      showToast('Chyba při nahrávání souboru: ' + e)
    } finally {
      setUploading(false)
    }
  }

  const getExtColor = (ext) => {
    if (ext === 'pdf') return '#EF4444'
    if (['doc','docx'].includes(ext)) return '#2563EB'
    if (['xls','xlsx'].includes(ext)) return '#16A34A'
    if (['jpg','jpeg','png','gif','webp'].includes(ext)) return '#D97706'
    return '#6B7280'
  }
  const getExtLabel = (ext) => {
    if (!ext) return 'FILE'
    return ext.toUpperCase().slice(0, 4)
  }

  // Otevře nahraný soubor dokumentu (documents/<relatedId>) v programu systému
  const openDocFile = async (d) => {
    try {
      const { appDataDir: _appDataDir, join: _join } = await import('@tauri-apps/api/path')
      const base = await _appDataDir()
      const fullPath = await _join(base, 'rentflow', 'documents', d.relatedId)
      await shellOpen(fullPath)
    } catch(e) { showToast('Nelze otevřít: ' + e) }
  }

  const renderDocsSection = (defaultSubject) => {
    const entityDocs = documents.filter(d => d.contractLinkId === id || d.relatedId === id)

    return (
      <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginTop: 0 }}>
        <div className="sec-head">
          <div className="sec-head-icon" style={{ background: 'var(--tone-gray-soft)', borderColor: 'var(--tone-gray-border)' }}>📎</div>
          <div className="sec-head-title">Související dokumenty</div>
          <button className="btn btn-sm" style={{ fontSize: 11.5, padding: '3px 10px', fontWeight: 700 }}
            onClick={() => { setDocForm(!docForm); setPickedFile(null); setDocName('') }}>
            {docForm ? 'Zrušit' : '+ Nahrát'}
          </button>
        </div>
        <div style={{ padding: '12px 16px' }}>
          {docForm && (
            <div style={{ background: 'var(--bg2)', padding: 12, borderRadius: 8, marginBottom: 12, border: '1px solid var(--border)' }}>
              {/* Drop zone / file picker */}
              {pickedFile ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 8, marginBottom: 8 }}>
                  <div style={{ width: 28, height: 28, borderRadius: 6, background: 'var(--tone-green-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: getExtColor(pickedFile.ext), fontWeight: 800, fontSize: 9, flexShrink: 0 }}>
                    {getExtLabel(pickedFile.ext)}
                  </div>
                  <div style={{ flex: 1, overflow: 'hidden' }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--tone-green-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pickedFile.filename}</div>
                  </div>
                  <button type="button" className="btn btn-sm" style={{ flexShrink: 0, fontSize: 11 }} onClick={handlePickFile}>Změnit</button>
                </div>
              ) : (
                <div
                  onDrop={handleDrop}
                  onDragOver={e => e.preventDefault()}
                  onClick={handlePickFile}
                  style={{ border: '2px dashed var(--border)', borderRadius: 8, padding: '16px 12px', textAlign: 'center', cursor: 'pointer', marginBottom: 8, color: 'var(--text3)', fontSize: 12, userSelect: 'none' }}
                >
                  📂 Přetáhněte soubor sem nebo <span style={{ color: 'var(--accent)', fontWeight: 600 }}>klikněte pro výběr</span>
                </div>
              )}
              <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', marginBottom: 8 }} placeholder="Název dokumentu" value={docName} onChange={e => setDocName(e.target.value)} />
              <div style={{ display: 'flex', gap: 8 }}>
                <select className="btn" style={{ flex: 1, textAlign: 'left' }} value={docCategory} onChange={e => setDocCategory(e.target.value)}>
                  <option value="Smlouva">Smlouva</option>
                  <option value="Dodatek k NS">Dodatek k NS</option>
                  <option value="Protokol">Protokol</option>
                  <option value="Faktura">Faktura</option>
                  <option value="Revize">Revize</option>
                  <option value="Půdorys">Půdorys</option>
                  <option value="Půdorys parkovacích stání">Půdorys parkovacích stání</option>
                  <option value="Ostatní">Ostatní</option>
                </select>
                <button className="btn btn-primary" onClick={() => handleAddDoc(defaultSubject)} disabled={!pickedFile || uploading}>
                  {uploading ? 'Nahrávám…' : 'Uložit'}
                </button>
              </div>
            </div>
          )}
          {(() => {
            // Řádek dokumentu (otevřít / smazat s potvrzením)
            const docRow = (d) => (
              <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: getExtColor(d.ext || 'pdf'), background: 'var(--bg)', border: '1px solid var(--border)', padding: '2px 6px', borderRadius: 4, flexShrink: 0 }}>
                    {getExtLabel(d.ext || 'pdf')}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text3)' }}>{d.uploadedAt} • {d.type}</div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                  {d.relatedId && d.relatedType === 'file' && (
                    <button className="btn btn-sm" style={{ padding: '4px 8px', fontSize: 11 }}
                      onClick={() => openDocFile(d)}>
                      📂 Otevřít
                    </button>
                  )}
                  {!isReadOnly && (
                    <button className="btn btn-sm btn-ghost" style={{ padding: '4px 8px' }} title="Upravit dokument" onClick={() => setEditDoc(d)}>✏️</button>
                  )}
                  {!isReadOnly && (
                    <button className="btn btn-sm btn-ghost" style={{ color: '#DC2626', padding: '4px 8px' }} title="Smazat dokument"
                      onClick={() => setConfirmDialog({ title: 'Smazat dokument?', text: `Dokument „${d.name}“ bude odstraněn.`, danger: true, okLabel: 'Smazat', onOk: () => deleteDocument(d.id) })}>✕</button>
                  )}
                </div>
              </div>
            )
            // U nájemce navíc dokumenty všech jeho smluv (i ukončených), seskupené podle smlouvy
            const tenantContractGroups = type === 'tenant'
              ? contracts.filter(c => c.tenantId === id)
                  .map(c => ({ c, a: assets.find(x => x.id === c.assetId), docs: documents.filter(d => d.contractLinkId === c.id) }))
                  .filter(g => g.docs.length > 0)
                  .sort((x, y) => (parseDate(y.c.start)?.getTime() || 0) - (parseDate(x.c.start)?.getTime() || 0))
              : []
            if (entityDocs.length === 0 && tenantContractGroups.length === 0) {
              return <EmptyState compact icon="📎" title="Zatím žádné dokumenty"
                text={type === 'tenant' ? 'Smlouvy, protokoly a dodatky nahrávejte v detailu příslušné smlouvy (záložka Dokumenty) – zobrazí se pak i tady.' : 'Soubor přidáte tlačítkem + Nahrát.'} />
            }
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {tenantContractGroups.map(g => (
                  <div key={g.c.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 6 }}>
                    <div onClick={() => onOpen && onOpen('contract', g.c.id)} title="Otevřít smlouvu"
                      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 800, color: 'var(--text2)', cursor: 'pointer' }}>
                      📄 Smlouva {g.a?.unit || '—'} <span style={{ fontWeight: 600, color: 'var(--text3)' }}>· {g.c.start || '?'} – {g.c.end || 'na dobu neurčitou'}</span>
                      <StatusPill kind={contractStatus(g.c).kind} text={contractStatus(g.c).text} size="sm" />
                    </div>
                    {g.docs.map(docRow)}
                  </div>
                ))}
                {entityDocs.length > 0 && type === 'tenant' && tenantContractGroups.length > 0 && (
                  <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--text2)' }}>👤 Dokumenty nájemce</div>
                )}
                {entityDocs.map(docRow)}
              </div>
            )
          })()}
        </div>
      </div>
    )
  }

  // --- NOVÉ: VYKRESLENÍ HISTORIE PLATEB (Jen pro Smlouvy) ---
  // Zálohy za rok (podklad pro vyúčtování) – po měsících, v měsíci předávky plné zálohy oběma nájemcům
  const renderDepositYear = (contract) => {
    const MONTHS_DY = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec']
    const years = []
    for (let y = 2026; y <= new Date().getFullYear(); y++) years.push(y)
    const { tracked, months } = depositMonths(contract, payments, assets, depYear, contracts)
    const anyYear = years.some(y => depositMonths(contract, payments, assets, y, contracts).months.length > 0)
    if (!anyYear) return null
    const sum = (k) => months.reduce((s, x) => s + x[k], 0)
    const hasWater = months.some(x => x.water > 0)
    const fmt = (v) => Math.round(v).toLocaleString('cs-CZ')
    const th = { padding: '6px 10px', fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', textAlign: 'right', borderBottom: '1px solid var(--border)' }
    const td = { padding: '6px 10px', fontSize: 12.5, textAlign: 'right', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }
    const diffEl = (v) => <b style={{ color: v < 0 ? '#DC2626' : v > 0 ? '#16A34A' : 'var(--text)' }}>{v > 0 ? '+' : v < 0 ? '−' : ''}{fmt(Math.abs(v))}</b>
    return (
      <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginTop: 14 }}>
        <div className="sec-head">
          <div className="sec-head-icon" style={{ background: 'var(--tone-blue-soft)', borderColor: 'var(--tone-blue-border)' }}>💧</div>
          <div className="sec-head-title">Zálohy {depYear} – podklad pro vyúčtování</div>
          <select className="btn btn-sm" value={depYear} onChange={e => { setDepYear(Number(e.target.value)); setSettleEdit(null) }} style={{ cursor: 'pointer' }}>
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        {months.length === 0 ? <div style={{ padding: 12, fontSize: 12.5, color: 'var(--text3)', fontStyle: 'italic' }}>V roce {depYear} smlouva neměla zálohy.</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={{ ...th, textAlign: 'left' }}>Měsíc</th><th style={th}>Předpis</th>{hasWater && <th style={th}>Voda (předpis)</th>}<th style={th}>Zaplaceno</th><th style={th}>Rozdíl</th></tr></thead>
            <tbody>
              {months.map(x => (
                <tr key={x.m}>
                  <td style={{ ...td, textAlign: 'left', color: 'var(--text2)' }}>{MONTHS_DY[x.m]}</td>
                  <td style={td}>{fmt(x.exp)}</td>{hasWater && <td style={{ ...td, color: 'var(--text2)' }}>{fmt(x.water)}</td>}
                  <td style={td}>{tracked ? fmt(x.paid) : '—'}</td><td style={td}>{tracked ? diffEl(x.paid - x.exp) : '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr style={{ background: 'var(--bg2)' }}>
              <td style={{ ...td, textAlign: 'left', fontWeight: 800 }}>Celkem</td>
              <td style={{ ...td, fontWeight: 800 }}>{fmt(sum('exp'))}</td>{hasWater && <td style={{ ...td, fontWeight: 800 }}>{fmt(sum('water'))}</td>}
              <td style={{ ...td, fontWeight: 800 }}>{tracked ? fmt(sum('paid')) : '—'}</td><td style={td}>{tracked ? diffEl(sum('paid') - sum('exp')) : '—'}</td>
            </tr></tfoot>
          </table>
        )}
        {!tracked && <div style={{ padding: '6px 12px', fontSize: 11.5, color: 'var(--text3)' }}>Platby záloh se u této smlouvy neevidují – zobrazen jen předpis.</div>}
        {/* Výsledek vyúčtování za rok (contract.energySettlements: kladná = doplatek, záporná = přeplatek) */}
        {months.length > 0 && (() => {
          const list = contract.energySettlements || []
          const cur = list.find(s => Number(s.year) === depYear)
          const save = async (next) => {
            await updateContract(contract.id, { ...contract, energySettlements: next })
            setSettleEdit(null)
            showToast(`Vyúčtování ${depYear} uloženo.`, 'success')
          }
          if (settleEdit) {
            const amt = Number(String(settleEdit.amount).replace(',', '.'))
            const ok = !isNaN(amt) && amt >= 0
            return (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '10px 12px', borderTop: '1px solid var(--border)', background: 'var(--bg2)' }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text)' }}>Vyúčtování {depYear}:</span>
                <select className="btn btn-sm" value={settleEdit.type} onChange={e => setSettleEdit({ ...settleEdit, type: e.target.value })} style={{ cursor: 'pointer' }}>
                  <option value="doplatek">Doplatek (nájemce doplácí)</option>
                  <option value="preplatek">Přeplatek (vracíme nájemci)</option>
                </select>
                <input type="number" min={0} className="btn btn-sm" style={{ width: 120, cursor: 'text', textAlign: 'right' }} placeholder="Kč"
                  value={settleEdit.amount} onChange={e => setSettleEdit({ ...settleEdit, amount: e.target.value })} />
                <button className="btn btn-sm btn-primary" disabled={!ok} style={{ opacity: ok ? 1 : 0.5 }}
                  onClick={() => save([...list.filter(s => Number(s.year) !== depYear), { year: depYear, amount: settleEdit.type === 'doplatek' ? amt : -amt }])}>Uložit</button>
                <button className="btn btn-sm" onClick={() => setSettleEdit(null)}>Zrušit</button>
              </div>
            )
          }
          const v = cur ? Number(cur.amount) : null
          return (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 12px', borderTop: '1px solid var(--border)', fontSize: 12.5 }}>
              <span style={{ color: 'var(--text2)', flex: 1 }}>
                Vyúčtování {depYear}:{' '}
                {v === null ? <span style={{ color: 'var(--text3)' }}>nezapsáno</span>
                  : <b style={{ color: v > 0 ? '#DC2626' : '#16A34A' }}>{v > 0 ? '▲ doplatek' : '▼ přeplatek'} {Math.abs(v).toLocaleString('cs-CZ')} Kč</b>}
              </span>
              {!isReadOnly && <button className="btn btn-sm btn-tone-blue" style={{ fontWeight: 700 }}
                onClick={() => setSettleEdit({ type: v !== null && v < 0 ? 'preplatek' : 'doplatek', amount: v !== null ? String(Math.abs(v)) : '' })}>
                {v === null ? '+ Zapsat vyúčtování' : '✏️ Upravit'}</button>}
              {!isReadOnly && v !== null && <button className="btn btn-sm btn-tone-red" title="Smazat vyúčtování"
                onClick={() => save(list.filter(s => Number(s.year) !== depYear))}>✕</button>}
            </div>
          )
        })()}
      </div>
    )
  }

  const renderPaymentsSection = (contract) => {
    const contractPayments = payments.filter(p => p.contractId === contract.id)

    // Smlouva ve skupině: platby skupiny se ukládají jednou na celou skupinu (bez contractId).
    // Tady jen ZOBRAZÍME podíl tohoto předmětu = platba × (předpis předmětu / předpis skupiny v měsíci).
    const MONTHS_GS = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec']
    const groupShareRows = !contract.groupLabel ? [] : payments
      .filter(p => p.groupLabel === contract.groupLabel && p.paymentType !== 'deposit' && p.month)
      .map(gp => {
        const [y, m] = gp.month.split('-').map(Number)
        const members = contracts.filter(x => x.groupLabel === contract.groupLabel && isContractBillable(x) && isContractInMonth(x, y, m))
        if (!members.some(x => x.id === contract.id)) return null
        const groupTotal = members.reduce((s, x) => s + getMonthRent(x, y, m), 0)
        const mine = getMonthRent(contract, y, m)
        const share = groupTotal > 0 ? Math.round(Number(gp.amount) * mine / groupTotal) : 0
        const full = !!gp.agreed || Number(gp.amount) >= groupTotal - 0.01
        return { gp, y, m, share, full }
      })
      .filter(Boolean)
      .sort((a, b) => (b.y * 12 + b.m) - (a.y * 12 + a.m))

    // Čtvrtletní/pololetní/roční smlouvy: měsíční řádky jedné úhrady (stejné platební okno,
    // datum a typ) se zobrazí jako jedna položka. Data v DB zůstávají po měsících.
    const freqPaymentLabel = { 'Čtvrtletně': 'Čtvrtletní platba', 'Pololetně': 'Pololetní platba', 'Ročně': 'Roční platba' }[contract.paymentFrequency]
    const MONTHS_CZ = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec']
    const fmtMonthKey = (k) => { const [y, m] = (k || '').split('-').map(Number); return MONTHS_CZ[m] ? `${MONTHS_CZ[m]} ${y}` : k }
    const monthIdx = (k) => { const [y, m] = (k || '').split('-').map(Number); return (y || 0) * 12 + (m || 0) }
    const paymentItems = []
    const groupsByKey = {}
    for (const p of contractPayments.slice().reverse()) {
      const [py, pm] = (p.month || '').split('-').map(Number)
      if (!freqPaymentLabel || isNaN(py) || isNaN(pm)) { paymentItems.push({ key: p.id, group: false, rows: [p] }); continue }
      const gk = `${getPeriodMonthKeys(contract, py, pm)[0]}|${p.date}|${p.paymentType}`
      if (!groupsByKey[gk]) { groupsByKey[gk] = { key: gk, group: true, rows: [] }; paymentItems.push(groupsByKey[gk]) }
      groupsByKey[gk].rows.push(p)
    }
    paymentItems.forEach(it => { if (it.group) it.rows.sort((a, b) => monthIdx(a.month) - monthIdx(b.month)) })

    const handleAddPaymentClick = async () => {
      if (!payAmount || !payDate || !payMonth) return
      const d = new Date(payDate)
      const [py, pm] = payMonth.split('-').map(Number)
      // Měsíčně → zvolený měsíc; čtvrtletně/pololetně/ročně → částka rozdělená do měsíců platebního okna
      // (stejně jako v Platbách). Zálohy jsou vždy za jeden měsíc.
      const keys = payType === 'deposit' ? [`${py}-${pm - 1}`] : getPeriodMonthKeys(contract, py, pm - 1)
      const exists = payments.some(p => p.contractId === contract.id && keys.includes(p.month) &&
        (payType === 'deposit' ? p.paymentType === 'deposit' : p.paymentType !== 'deposit'))
      if (exists) {
        showToast('Za tento měsíc už je platba zapsaná – upravte ji v Platbách (✏️), jinak by se počítala dvakrát.', 'warning')
        return
      }
      setLastPayDate(payDate)
      const perMonth = Number(payAmount) / keys.length
      for (const k of keys) {
        await addPayment({
          contractId: contract.id,
          amount: perMonth,
          status: 'paid',
          date: d.toLocaleDateString('cs-CZ'),
          month: k,
          paymentType: payType,
          note: '',
        })
      }
      setPayForm(false)
      setPayAmount('')
    }

    return (
      <>
      <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginTop: 0 }}>
        <div className="sec-head">
          <div className="sec-head-icon" style={{ background: 'var(--tone-green-soft)', borderColor: 'var(--tone-green-border)' }}>💳</div>
          <div className="sec-head-title">Historie plateb</div>
          {!isReadOnly && !contract.groupLabel && <button className="btn btn-sm" style={{ fontSize: 11.5, padding: '3px 10px', fontWeight: 700 }} onClick={() => {
            setPayForm(!payForm)
            if (!payForm) {
              const t = new Date()
              setPayMonth(`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`)
              setPayType('rent')
              setPayAmount(getMonthRent(contract, t.getFullYear(), t.getMonth()))
            }
          }}>
            {payForm ? 'Zrušit' : '+ Přidat platbu'}
          </button>}
        </div>
        <div style={{ padding: '12px 16px' }}>
          {contract.groupLabel && (
            <div style={{ fontSize: 12, color: 'var(--text2)', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', marginBottom: 12 }}>
              Smlouva je ve skupině plateb „{contract.groupLabel}“ – platba se zapisuje jednou za celou skupinu v Platbách (řádek 🔗 skupiny).
            </div>
          )}
          {payForm && (() => {
            const isResC = assets.find(x => x.id === contract.assetId)?.type === 'residential'
            const [py, pm] = (payMonth || '').split('-').map(Number)
            const setDefaultAmount = (type, y, m) => {
              if (!y || !m) return
              setPayAmount(type === 'deposit' ? getMonthDeposits(contract, y, m - 1, contracts).deposit : getMonthRent(contract, y, m - 1))
            }
            const lbl = { display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text2)', marginBottom: 4 }
            return (
              <div style={{ background: 'var(--tone-green-soft)', padding: 12, borderRadius: 8, marginBottom: 12, border: '1px solid var(--tone-green-border)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: isResC ? '1fr 1fr' : '1fr', gap: 8, marginBottom: 8 }}>
                  <div>
                    <label style={lbl}>Za měsíc</label>
                    <input type="month" className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'pointer', background: 'var(--bg)' }} value={payMonth}
                      onChange={e => { setPayMonth(e.target.value); const [y, m] = e.target.value.split('-').map(Number); setDefaultAmount(payType, y, m) }} />
                  </div>
                  {isResC && (
                    <div>
                      <label style={lbl}>Typ platby</label>
                      <select className="btn" style={{ width: '100%', cursor: 'pointer', background: 'var(--bg)' }} value={payType}
                        onChange={e => { setPayType(e.target.value); setDefaultAmount(e.target.value, py, pm) }}>
                        <option value="rent">Nájem (+ parkování)</option>
                        <option value="deposit">Zálohy</option>
                      </select>
                    </div>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                  <div>
                    <label style={lbl}>Částka (Kč)</label>
                    <input type="number" className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'text', background: 'var(--bg)' }} value={payAmount} onChange={e => setPayAmount(e.target.value)} />
                    {py && pm && <PayAmountHint amount={payAmount} expected={payType === 'deposit' ? getMonthDeposits(contract, py, pm - 1, contracts).deposit : getMonthRent(contract, py, pm - 1)} />}
                  </div>
                  <div>
                    <label style={lbl}>Datum úhrady</label>
                    <input type="date" className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'text', background: 'var(--bg)' }} value={payDate} onChange={e => setPayDate(e.target.value)} />
                  </div>
                </div>
                {(PERIOD_LEN[contract.paymentFrequency] || 1) > 1 && payType === 'rent' && (
                  <div style={{ fontSize: 11.5, color: 'var(--text2)', marginBottom: 8 }}>Částka se rozdělí do měsíců platebního období, do kterého zvolený měsíc patří.</div>
                )}
                <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center', fontWeight: 700 }} onClick={handleAddPaymentClick}>Uložit platbu</button>
              </div>
            )
          })()}
          {groupShareRows.length > 0 && (
            <div style={{ marginBottom: contractPayments.length > 0 ? 14 : 0 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', marginBottom: 8 }}>
                <span style={{ fontSize: 10, background: 'var(--tone-violet-soft)', color: 'var(--tone-violet-text)', padding: '2px 7px', borderRadius: 8, fontWeight: 800, marginRight: 6 }}>🔗 {contract.groupLabel}</span>
                podíl na platbě skupiny podle nájemného
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {groupShareRows.map(({ gp, y, m, share, full }) => {
                  const col = full ? '#16A34A' : '#D97706'
                  return (
                    <div key={gp.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto auto', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: `inset 5px 0 0 ${col}` }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text)' }}>{MONTHS_GS[m]} {y}</div>
                        <div style={{ fontSize: 11, color: 'var(--text3)' }}>skupina zaplatila {Math.round(Number(gp.amount)).toLocaleString('cs-CZ')} Kč{gp.date ? ` · přijato ${gp.date}` : ''}</div>
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 900, color: col, whiteSpace: 'nowrap' }}>{share.toLocaleString('cs-CZ')} Kč</div>
                      <StatusPill kind={full ? 'paid' : 'partial'} size="sm" />
                    </div>
                  )
                })}
              </div>
            </div>
          )}
          {contractPayments.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {paymentItems.map(item => {
                // Měsíční smlouva → původní řádek
                if (!item.group) {
                  const p = item.rows[0]
                  return (
                    <div key={item.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8 }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 800, color: '#16A34A' }}>+ {Number(p.amount).toLocaleString('cs-CZ')} Kč</div>
                        <div style={{ fontSize: 11, color: 'var(--text3)' }}>Přijato: {p.date}{p.paymentType === 'deposit' ? ' · zálohy' : ''}</div>
                        {p.note && <div style={{ fontSize: 11.5, color: 'var(--text2)', marginTop: 2 }}>📝 {p.note}</div>}
                      </div>
                      <button className="btn btn-sm btn-ghost" style={{ color: '#DC2626', padding: '4px 8px' }} onClick={() => removePayments([p])}>✕</button>
                    </div>
                  )
                }
                // Víceměsíční smlouva → jedna položka za úhradu celého období
                const rows = item.rows
                const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
                const sameAmount = rows.every(r => Math.abs(Number(r.amount) - Number(rows[0].amount)) < 0.01)
                const range = rows.length > 1
                  ? `${fmtMonthKey(rows[0].month)} – ${fmtMonthKey(rows[rows.length - 1].month)}`
                  : fmtMonthKey(rows[0].month)
                const fmtKc = (v) => v.toLocaleString('cs-CZ', { maximumFractionDigits: 2 })
                return (
                  <div key={item.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8 }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#16A34A' }}>+ {fmtKc(total)} Kč</div>
                      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text2)', marginTop: 1 }}>{freqPaymentLabel} · {range}</div>
                      <div style={{ fontSize: 11, color: 'var(--text3)' }}>
                        Přijato: {rows[0].date} · {sameAmount ? `${rows.length} × ${fmtKc(Number(rows[0].amount))} Kč` : `${rows.length} měs.`}
                      </div>
                    </div>
                    <button className="btn btn-sm btn-ghost" style={{ color: '#DC2626', padding: '4px 8px' }} onClick={() => setConfirmDialog({
                      title: `Smazat ${freqPaymentLabel.toLowerCase()}?`,
                      text: `Smaže se úhrada za ${range} (${rows.length} měs., celkem ${fmtKc(total)} Kč).`,
                      danger: true,
                      okLabel: 'Smazat',
                      onOk: () => removePayments(rows, { confirm: false }),
                    })}>✕</button>
                  </div>
                )
              })}
            </div>
          ) : groupShareRows.length === 0 && (
            <EmptyState compact icon="💳" title="Zatím žádné platby" text="Platby se zapisují v Platbách nebo tady přes + Přidat platbu." />
          )}
        </div>
      </div>
      {renderDepositYear(contract)}
      </>
    )
  }

  // ── KARTA NÁJEMCE ──
  const renderTenant = () => {
    const t = tenants.find(x => x.id === id)
    if (!t) return <div style={{ padding: '24px 32px' }}>Nájemce nenalezen.</div>
    // Platné smlouvy (aktivní + ukončené s budoucím koncem)
    const activeContracts = contracts.filter(c => c.tenantId === id && isContractOccupying(c))
    // Smlouvy účtované v aktuálním měsíci (vč. ukončené v tomto měsíci, bez smluv začínajících později)
    const nowT = new Date()
    const monthContracts = contracts.filter(c => c.tenantId === id && isContractBillable(c) && isContractInMonth(c, nowT.getFullYear(), nowT.getMonth()))
    // Saldo od 1. 1. 2026 za měsíce po splatnosti, striktně po firmách (záporné = dluh)
    const saldo = tenantSaldo(id, contracts, payments, assets)
    const saldoFirms = saldo.firms.filter(f => f.rent !== 0 || f.deposit !== 0)
    const fmtSaldo = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('cs-CZ')} Kč`

    let defaultSubject = billingGroups.find(g => !g.isVatPayer)?.val || ''
    if (activeContracts.length > 0) {
      const relatedAsset = assets.find(a => a.id === activeContracts[0].assetId)
      if (relatedAsset) defaultSubject = relatedAsset.subject
    }

    const handleEditClick = () => {
      setFormData({
        name: t.name || '', phone: t.phone || '', email: t.email || '',
        ico: t.ico || '', dic: t.dic || '', address: t.address || '',
        bankAccount: t.bankAccount || '', tags: t.tags ? [...t.tags] : [],
        contactPerson: t.contactPerson || '', whatsapp: t.whatsapp || '',
        billingEmail: t.billingEmail || '', birthDate: t.birthDate || '', idCard: t.idCard || '',
      })
      setIsEditing(true)
    }

    const handleSave = (e) => {
      e.preventDefault()
      updateTenant(id, { ...t, ...formData })
      setIsEditing(false)
    }

    const isCompany = t.tenantType === 'company'
    const lbl2 = (text) => <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>{text}</label>

    if (isEditing) {
      return (
        <form onSubmit={handleSave} style={{ padding: '24px 32px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4, color: 'var(--text)' }}>Úprava klienta</div>
          <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 8, padding: '6px 10px', background: 'var(--bg2)', borderRadius: 8, display: 'inline-flex', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}>
            {isCompany ? '🏢 Firma' : '👤 Fyzická osoba'}
          </div>

          <div>
            {lbl2(isCompany ? 'Název společnosti *' : 'Jméno a příjmení *')}
            <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required autoFocus />
          </div>

          {isCompany ? (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  {lbl2('IČ')}
                  <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.ico} onChange={e => setFormData({...formData, ico: e.target.value})} />
                </div>
                <div>
                  {lbl2('DIČ')}
                  <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.dic} onChange={e => setFormData({...formData, dic: e.target.value})} />
                </div>
              </div>
              <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 10, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  {lbl2('Kontaktní osoba')}
                  <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.contactPerson} onChange={e => setFormData({...formData, contactPerson: e.target.value})} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, paddingLeft: 10, borderLeft: '2px solid var(--border)' }}>
                  <div>
                    {lbl2('Kontaktní telefon')}
                    <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value})} />
                  </div>
                  <div>
                    {lbl2('Kontaktní e-mail')}
                    <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} />
                  </div>
                </div>
              </div>
              <div>
                {lbl2('WhatsApp skupina')}
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.whatsapp} onChange={e => setFormData({...formData, whatsapp: e.target.value})} />
              </div>
              <div>
                {lbl2('E-mail fakturace')}
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.billingEmail} onChange={e => setFormData({...formData, billingEmail: e.target.value})} />
              </div>
              <div>
                {lbl2('Sídlo firmy')}
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.address} onChange={e => setFormData({...formData, address: e.target.value})} />
              </div>
              <div>
                {lbl2('Bankovní účet společnosti')}
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} placeholder="123456789/0800" value={formData.bankAccount} onChange={e => setFormData({...formData, bankAccount: e.target.value})} />
              </div>
            </>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  {lbl2('Rodné číslo / Datum narození')}
                  <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} placeholder="1. 1. 1980" value={formData.birthDate} onChange={e => setFormData({...formData, birthDate: e.target.value})} />
                </div>
                <div>
                  {lbl2('Číslo OP / pasu')}
                  <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.idCard} onChange={e => setFormData({...formData, idCard: e.target.value})} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  {lbl2('Kontaktní telefon')}
                  <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value})} />
                </div>
                <div>
                  {lbl2('Kontaktní e-mail')}
                  <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} />
                </div>
              </div>
              <div>
                {lbl2('Trvalé bydliště')}
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.address} onChange={e => setFormData({...formData, address: e.target.value})} />
              </div>
              <div>
                {lbl2('Bankovní účet')}
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} placeholder="123456789/0800" value={formData.bankAccount} onChange={e => setFormData({...formData, bankAccount: e.target.value})} />
              </div>
            </>
          )}

          <div style={{ marginTop: 8, padding: 12, background: 'var(--bg2)', borderRadius: 8, border: '1px solid var(--border)' }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text3)', marginBottom: 12 }}>Správa Tagů</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {formData.tags && formData.tags.length > 0 ? formData.tags.map(tag => (
                <span key={tag} className="badge" style={{ background: 'var(--accent-light)', color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 6, paddingRight: 6 }}>
                  {tag}
                  <div onClick={() => handleRemoveTag(tag)} style={{ cursor: 'pointer', background: 'rgba(0,0,0,0.1)', borderRadius: '50%', width: 16, height: 16, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 'bold' }}>✕</div>
                </span>
              )) : <span style={{ fontSize: 12, color: 'var(--text3)' }}>Zatím žádné tagy.</span>}
            </div>
            <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left', marginBottom: 8, padding: '8px 12px' }} value="" onChange={(e) => { if (e.target.value) handleAddTag(e.target.value) }}>
              <option value="">+ Vybrat předpřipravený tag...</option>
              {PREDEFINED_TAGS.map(tag => {
                const isSelected = formData.tags.includes(tag)
                return <option key={tag} value={tag} disabled={isSelected}>{isSelected ? `✓ ${tag}` : tag}</option>
              })}
            </select>
            <div style={{ display: 'flex', gap: 8 }}>
              <input type="text" className="btn" style={{ flex: 1, cursor: 'text', textAlign: 'left' }} placeholder="Nebo napište vlastní tag..." value={customTagInput} onChange={e => setCustomTagInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddTag(customTagInput) } }} />
              <button type="button" className="btn" onClick={() => handleAddTag(customTagInput)}>Přidat</button>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setIsEditing(false)}>Zrušit</button>
            <button type="submit" className="btn btn-primary">Uložit změny</button>
          </div>
        </form>
      )
    }

    return (
      <div style={{ padding: '24px 32px' }}>
        {/* ── Pás nájemce + klíčové údaje + záložky ── */}
        {(() => {
          const now = new Date()
          const y = now.getFullYear(), m = now.getMonth(), key = `${y}-${m}`
          let unpaid = 0, overdue = 0
          const seenG = new Set()
          const ctxM = { payments, contracts, assets }
          monthContracts.filter(c => c.paymentFrequency !== 'Zahrnuto v nájemném').forEach(c => {
            let paid
            if (c.groupLabel) {
              if (seenG.has(c.groupLabel)) return
              seenG.add(c.groupLabel)
              paid = groupMonthStatus(c.groupLabel, y, m, ctxM).status === 'paid'
            } else {
              paid = contractMonthStatus(c, y, m, ctxM).complete
            }
            if (!paid) { unpaid++; if (overdueDays(c, y, m) > 0) overdue++ }
          })
          const initials = (() => {
            if (t.initials) return t.initials
            const words = (t.name || '').replace(/,|s\.\s*r\.\s*o\.|a\.\s*s\.|spol\./gi, ' ').trim().split(/\s+/).filter(Boolean)
            return words.length ? ((words[0][0] || '') + (words[1]?.[0] || words[0][1] || '')).toUpperCase() : '??'
          })()
          const kv = (label, value, color) => (
            <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '8px 12px', minWidth: 0 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 3 }}>{label}</div>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: color || 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{value}</div>
            </div>
          )
          const tabs = [{ id: 'overview', label: 'Přehled' }, { id: 'contracts', label: 'Smlouvy' }, { id: 'payments', label: 'Platby' }, { id: 'docs', label: 'Dokumenty' }]
          return (
            <div className="rf-tabs-head" style={{ marginBottom: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ background: 'var(--accent)', borderRadius: 14, padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ width: 44, height: 44, borderRadius: 12, background: 'rgba(255,255,255,0.2)', color: '#fff', fontSize: 16, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{initials}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'rgba(255,255,255,0.85)' }}>{isCompany ? `Firma${t.ico ? ` · IČ ${t.ico}` : ''}` : t.tenantType ? 'Fyzická osoba' : 'Nájemce'}</div>
                  <div style={{ fontSize: 20, fontWeight: 800, color: '#fff', lineHeight: 1.25, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.name}</div>
                </div>
                <StatusPill kind={activeContracts.length ? 'active' : 'ended'} text={activeContracts.length ? `${activeContracts.length} ${activeContracts.length === 1 ? 'platná smlouva' : activeContracts.length < 5 ? 'platné smlouvy' : 'platných smluv'}` : 'Bez platné smlouvy'} style={{ boxShadow: '0 0 0 2px rgba(255,255,255,0.35)' }} />
                {!isReadOnly && (
                  <button onClick={handleEditClick} style={{ background: '#fff', color: '#12654A', border: 'none', borderRadius: 8, padding: '6px 12px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', flexShrink: 0 }}>Upravit</button>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
                {kv('Telefon', t.phone || '—')}
                {kv('E-mail', t.email || '—')}
                {kv('Tento měsíc', unpaid ? `✕ ${unpaid} neuhrazeno` : monthContracts.length ? '✓ Vše uhrazeno' : '—', unpaid ? '#DC2626' : monthContracts.length ? '#16A34A' : null)}
                {(() => {
                  // Saldo: jedna firma → částka; víc firem se nesčítá (striktní oddělení) → počet firem, rozpis v Platbách
                  const debt = saldoFirms.filter(f => f.rent + f.deposit < 0)
                  if (saldoFirms.length === 0) return kv('Saldo', '✓ 0 Kč', '#16A34A')
                  if (saldoFirms.length === 1) { const v = saldoFirms[0].rent + saldoFirms[0].deposit; return kv('Saldo', fmtSaldo(v), v < 0 ? '#DC2626' : '#16A34A') }
                  return kv('Saldo', debt.length ? `⚠ dluh u ${debt.length} firem` : '✓ přeplatek', debt.length ? '#DC2626' : '#16A34A')
                })()}
              </div>
              {/* Záložky – neaktivní tmavý text na světlém, aktivní bílý text na zelené */}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingBottom: 2, borderBottom: '1px solid var(--border)' }}>
                {tabs.map(tb => {
                  const on = tenantTab === tb.id
                  return (
                    <button key={tb.id} onClick={() => setTenantTab(tb.id)} style={{
                      padding: '8px 18px', borderRadius: '10px 10px 0 0', fontSize: 13.5, fontWeight: 800, cursor: 'pointer',
                      background: on ? 'var(--accent)' : 'var(--bg2)', color: on ? '#fff' : 'var(--text)',
                      border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`, borderBottom: 'none', marginBottom: -3,
                    }}>{tb.label}</button>
                  )
                })}
              </div>
            </div>
          )
        })()}

        {tenantTab === 'overview' && (<>
        {activeContracts.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <FirmRentSummary rows={tenantRentsByFirm(activeContracts, assets, firms)} large />
          </div>
        )}
        <TenantTimeline tenantId={id} onOpen={onOpen} />
        {tenantAmendmentGroups(id, groupAmendments, contracts).map(({ contract: gc, records }) => (
          <GroupAmendmentHistory key={gc.id} contract={gc} records={records} onOpen={onOpen} onNew={(base) => setAmendFor(base)} />
        ))}
        {t.tags && t.tags.length > 0 && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 16 }}>
            {t.tags.map(tag => <span key={tag} className="badge" style={{ background: 'var(--accent-light)', color: 'var(--accent)' }}>{tag}</span>)}
          </div>
        )}

        {/* Kontaktní údaje – karta s řádky „popisek – hodnota“ (jako Finanční přehled smlouvy), členěná na oddíly */}
        {(() => {
          const sections = isCompany ? [
            [null, [['Kontaktní osoba', t.contactPerson], ['Telefon', t.phone || '—'], ['E-mail', t.email || '—'], ['WhatsApp', t.whatsapp]]],
            ['Firma', [['IČ / DIČ', [t.ico, t.dic].filter(Boolean).join(' · ')], ['Sídlo', t.address]]],
            ['Platby', [['Bankovní účet', t.bankAccount], ['E-mail fakturace', t.billingEmail]]],
          ] : t.tenantType ? [
            [null, [['Telefon', t.phone || '—'], ['E-mail', t.email || '—']]],
            ['Osobní údaje', [['Rodné číslo / datum narození', t.birthDate], ['Číslo OP / pasu', t.idCard], ['Trvalé bydliště', t.address]]],
            ['Platby', [['Bankovní účet', t.bankAccount]]],
          ] : [
            // starší záznamy bez typu nájemce
            [null, [['Telefon', t.phone || '—'], ['E-mail', t.email || '—'], ['IČO', t.ico], ['DIČ', t.dic], ['Adresa', t.address], ['Bankovní účet', t.bankAccount]]],
          ]
          const sub = { padding: '6px 16px', fontSize: 10.5, fontWeight: 800, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', background: 'var(--bg2)', borderTop: '1px solid var(--border)' }
          return (
            <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginBottom: 16 }}>
              <SectionHeader icon="📇" tone="violet" title="Kontaktní údaje"
                actions={t.tenantType && (
                  <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 8, background: isCompany ? 'var(--tone-blue-soft)' : 'var(--tone-green-soft)', color: isCompany ? 'var(--tone-blue-text)' : 'var(--tone-green-text)', border: `1px solid ${isCompany ? 'var(--tone-blue-border)' : 'var(--tone-green-border)'}` }}>
                    {isCompany ? '🏢 Firma' : '👤 Fyzická osoba'}
                  </span>
                )} />
              {sections.map(([title, rows]) => {
                const filled = rows.filter(([, v]) => v)
                if (!filled.length) return null
                return (
                  <React.Fragment key={title || 'main'}>
                    {title && <div style={sub}>{title}</div>}
                    {filled.map(([k, v], i) => (
                      <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '9px 16px', borderTop: (i || title) ? '1px solid var(--border2)' : 'none', fontSize: 13.5 }}>
                        <span style={{ color: 'var(--text2)', flexShrink: 0 }}>{k}</span>
                        <span style={{ fontWeight: 700, color: 'var(--text)', textAlign: 'right', overflowWrap: 'anywhere' }}>{v}</span>
                      </div>
                    ))}
                  </React.Fragment>
                )
              })}
            </div>
          )
        })()}

        {/* Poznámky nájemce + poznámky z jeho smluv (📌 = staré pole poznámky ve smlouvě) */}
        {(() => {
          const unitOf = (c) => assets.find(a => a.id === c.assetId)?.unit || '?'
          const related = []
          contracts.filter(c => c.tenantId === t.id).forEach(c => {
            const open = () => onOpen('contract', c.id)
            if (c.contractNotes && c.contractNotes.trim()) related.push({ note: { id: 'pin:' + c.id, text: c.contractNotes, createdAt: '📌 Poznámka ve smlouvě' }, label: unitOf(c), onOpen: open, pinned: true })
            notesOf(notes, 'contract', c.id).forEach(n => related.push({ note: n, label: unitOf(c), onOpen: open }))
          })
          related.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.note.createdAt).localeCompare(String(a.note.createdAt)))
          return <NotesSection entityType="tenant" entityId={t.id} related={related} style={{ marginBottom: 16 }} />
        })()}

        </>)}

        {/* Záložka Platby – stav za tento měsíc + přijaté platby (vlastní i platby skupin) */}
        {tenantTab === 'payments' && (() => {
          const MONTHS_T = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec']
          const mk = (k) => { const [yy, mm] = (k || '').split('-').map(Number); return isNaN(yy) ? 0 : yy * 12 + mm }
          const fmtK = (k) => { const [yy, mm] = (k || '').split('-').map(Number); return MONTHS_T[mm] ? `${MONTHS_T[mm]} ${yy}` : k }
          const myContracts = contracts.filter(c => c.tenantId === t.id)
          const ids = new Set(myContracts.map(c => c.id))
          const myGroups = new Set(myContracts.map(c => c.groupLabel).filter(Boolean))
          const now = new Date()
          const y = now.getFullYear(), m = now.getMonth(), key = `${y}-${m}`
          const ctxI = { payments, contracts, assets }
          // Položky měsíce (smlouvy / skupiny) přes jednotný stav měsíce
          const buildItems = (list, yy, mm) => {
            const out = [], seenG = new Set()
            list.filter(c => c.paymentFrequency !== 'Zahrnuto v nájemném').forEach(c => {
              const subj = contractSubject(c, assets)
              if (c.groupLabel) {
                if (seenG.has(c.groupLabel)) return
                seenG.add(c.groupLabel)
                const st = groupMonthStatus(c.groupLabel, yy, mm, ctxI).status
                out.push({ id: 'g' + c.groupLabel, label: `🔗 ${c.groupLabel}`, subj, paid: st === 'paid', st, od: st === 'paid' ? 0 : overdueDays(c, yy, mm), due: dueDateFor(c, yy, mm) })
              } else {
                const a2 = assets.find(x => x.id === c.assetId)
                const ms = contractMonthStatus(c, yy, mm, ctxI)
                out.push({ id: c.id, label: a2?.unit || '—', subj, paid: ms.complete, st: ms.status, od: ms.complete ? 0 : overdueDays(c, yy, mm), due: dueDateFor(c, yy, mm) })
              }
            })
            return out
          }
          const items = buildItems(monthContracts, y, m)
          // Platba předem (byty…): příští měsíc je splatný už v tomto měsíci → ukázat, jakmile splatnost nastala
          const ny = m === 11 ? y + 1 : y, nm = (m + 1) % 12
          const todayD = new Date(); todayD.setHours(0, 0, 0, 0)
          const nextItems = buildItems(myContracts.filter(c => isContractBillable(c) && isContractInMonth(c, ny, nm)), ny, nm)
            .filter(it => it.due && it.due <= todayD)
          // Přijaté platby: sloučit měsíce jedné úhrady (víceměsíční platby)
          const rows = {}
          payments.filter(p => ids.has(p.contractId) || (p.groupLabel && myGroups.has(p.groupLabel))).forEach(p => {
            const k = `${p.groupLabel ? 'g:' + p.groupLabel : p.contractId}|${p.date}|${p.paymentType}`
            ;(rows[k] = rows[k] || []).push(p)
          })
          const hist = Object.values(rows).map(ps => {
            ps.sort((p, q) => mk(p.month) - mk(q.month))
            const p0 = ps[0]
            const c0 = p0.groupLabel ? myContracts.find(c => c.groupLabel === p0.groupLabel) : myContracts.find(c => c.id === p0.contractId)
            const a0 = c0 ? assets.find(x => x.id === c0.assetId) : null
            return {
              ps, last: mk(ps[ps.length - 1].month),
              label: p0.groupLabel ? `🔗 ${p0.groupLabel}` : (a0?.unit || '—'),
              firm: c0 && getFirm ? getFirm(contractSubject(c0, assets)) : null,
              months: ps.length > 1 ? `${fmtK(ps[0].month)} – ${fmtK(ps[ps.length - 1].month)}` : fmtK(p0.month),
              total: ps.reduce((sum, p) => sum + (Number(p.amount) || 0), 0),
              date: p0.date, deposit: p0.paymentType === 'deposit',
            }
          }).sort((p, q) => q.last - p.last)
          const renderMonthItems = (list) => (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 18 }}>
                  {list.map(it => {
                    const f = getFirm ? getFirm(it.subj) : null
                    return (
                      <div key={it.id} style={{ display: 'grid', gridTemplateColumns: '26px minmax(0, 1fr) auto', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--bg)', border: '1.5px solid var(--border)', borderRadius: 10, boxShadow: `inset 5px 0 0 ${it.paid ? '#16A34A' : it.st === 'partial' ? '#D97706' : '#DC2626'}` }}>
                        {f ? <FirmBadge firm={f} size={24} /> : <span />}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.label}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--text2)' }}>{it.subj}</div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3 }}>
                          <StatusPill kind={it.st || (it.paid ? 'paid' : 'unpaid')} size="sm" />
                          {it.od > 0 && <span style={{ fontSize: 11, fontWeight: 800, color: '#DC2626' }}>⚠ po splatnosti {it.od} {it.od === 1 ? 'den' : it.od < 5 ? 'dny' : 'dní'}</span>}
                        </div>
                      </div>
                    )
                  })}
                </div>
          )
          const sectionTitle = (txt) => <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', color: 'var(--text2)', margin: '4px 0 8px' }}>{txt}</div>
          return (
            <div>
              {sectionTitle(`Tento měsíc – ${MONTHS_T[m]} ${y}`)}
              {items.length === 0 ? <div style={{ fontSize: 13, color: 'var(--text3)', fontStyle: 'italic', marginBottom: 14 }}>Žádné aktivní placené smlouvy.</div> : renderMonthItems(items)}
              {nextItems.length > 0 && <>
                {sectionTitle(`Příští měsíc – ${MONTHS_T[nm]} ${ny} · platba předem, už splatné`)}
                {renderMonthItems(nextItems)}
              </>}
              {(() => {
                // Platební morálka: datum úhrady vs. splatnost za posledních 12 měsíců (jen platby s určitelnou splatností)
                const d = tenantPaymentDiscipline(t.id, { payments, contracts })
                if (!d.count) return null
                const tone = d.late === 0 ? 'green' : d.avgLate > 10 || d.late / d.count > 0.5 ? 'red' : 'amber'
                const dny = (n) => `${n} ${n === 1 ? 'den' : n < 5 ? 'dny' : 'dní'}`
                return (<>
                  {sectionTitle('Platební morálka (posledních 12 měsíců)')}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 12px', marginBottom: 18, borderRadius: 10,
                    background: `var(--tone-${tone}-soft)`, border: `1px solid var(--tone-${tone}-border)`, color: `var(--tone-${tone}-text)`, fontSize: 13, fontWeight: 700 }}>
                    <span>{d.late === 0 ? `✓ Všech ${d.count} plateb včas` : `${d.late} z ${d.count} plateb po splatnosti`}</span>
                    {d.late > 0 && <span style={{ fontWeight: 600 }}>· průměrně {dny(d.avgLate)} · nejvíc {dny(d.maxLate)}</span>}
                  </div>
                </>)
              })()}
              {sectionTitle('Saldo od 1. 1. 2026 (měsíce po splatnosti)')}
              {saldoFirms.length === 0 ? <div style={{ fontSize: 13, color: '#16A34A', fontWeight: 700, marginBottom: 18 }}>✓ Vše vyrovnáno</div> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 18 }}>
                  {saldoFirms.map(sf => {
                    const f = (firms || []).find(x => x.name === sf.firm)
                    const debtItems = saldo.items.filter(it => it.firm === sf.firm && it.diff !== 0)
                    return (
                      <div key={sf.firm} style={{ border: '1.5px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
                        <div style={{ display: 'grid', gridTemplateColumns: '26px minmax(0, 1fr) auto auto', alignItems: 'center', gap: 12, padding: '8px 12px', background: 'var(--bg2)' }}>
                          {f ? <FirmBadge firm={f} size={24} /> : <span />}
                          <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--text)' }}>{sf.firm}</div>
                          <div style={{ fontSize: 12.5, color: 'var(--text2)', whiteSpace: 'nowrap' }}>nájem <b style={{ color: sf.rent < 0 ? '#DC2626' : sf.rent > 0 ? '#16A34A' : 'var(--text)' }}>{fmtSaldo(sf.rent)}</b></div>
                          <div style={{ fontSize: 12.5, color: 'var(--text2)', whiteSpace: 'nowrap' }}>zálohy <b style={{ color: sf.deposit < 0 ? '#DC2626' : sf.deposit > 0 ? '#16A34A' : 'var(--text)' }}>{fmtSaldo(sf.deposit)}</b></div>
                        </div>
                        {(() => {
                          const dn = findDebtNote(debtNotes, t.id, sf.firm)
                          if (!dn && (isReadOnly || (sf.rent >= 0 && sf.deposit >= 0))) return null
                          return (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px 6px 50px', borderTop: '1px solid var(--border)' }}>
                              <div style={{ flex: 1 }}>{dn ? <DebtNoteLine note={dn} /> : <span style={{ fontSize: 12, color: 'var(--text3)' }}>Bez poznámky k dluhu</span>}</div>
                              {!isReadOnly && <button className="btn btn-sm" style={{ whiteSpace: 'nowrap' }} onClick={() => setNoteFor({ tenantId: t.id, firm: sf.firm, tenantName: t.name })}>{dn ? '📝 Upravit' : '📝 Poznámka'}</button>}
                            </div>
                          )
                        })()}
                        {debtItems.slice(-24).reverse().map((it, i) => (
                          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '6px 12px 6px 50px', borderTop: '1px solid var(--border)', fontSize: 12.5 }}>
                            <span style={{ color: 'var(--text2)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{MONTHS_T[it.m]} {it.y} · {it.label} · {it.kind === 'deposit' ? 'zálohy' : 'nájem'} <span style={{ color: 'var(--text3)' }}>(předpis {Math.round(it.expected).toLocaleString('cs-CZ')}, zaplaceno {Math.round(it.paid).toLocaleString('cs-CZ')})</span></span>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                              <b style={{ color: it.diff < 0 ? '#DC2626' : '#16A34A', whiteSpace: 'nowrap' }}>{fmtSaldo(it.diff)}</b>
                              {/* Uhradit jen měsíc úplně bez platby, měsíční smlouva nebo skupina (víceměsíční a doplatky v Platbách) */}
                              {!isReadOnly && it.diff < 0 && !it.hasPayment && !it.multi && (
                                <button type="button" className="btn btn-sm btn-tone-green" style={{ padding: '2px 9px', fontWeight: 700 }}
                                  onClick={() => setSaldoPay({ it, amount: String(Math.round((it.groupLabel ? it.groupExpected : it.expected) * 100) / 100), date: getLastPayDate(), note: '' })}>Uhradit</button>
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    )
                  })}
                </div>
              )}
              {sectionTitle('Přijaté platby')}
              {hist.length === 0 ? <div style={{ fontSize: 13, color: 'var(--text3)', fontStyle: 'italic' }}>Zatím žádné zapsané platby.</div> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {hist.slice(0, 60).map((h, i) => (
                    <div key={i} style={{ display: 'grid', gridTemplateColumns: '26px minmax(0, 1fr) auto', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 10 }}>
                      {h.firm ? <FirmBadge firm={h.firm} size={24} /> : <span />}
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{h.months}{h.deposit ? ' · zálohy' : ''}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{h.label}{h.date ? ` · přijato ${h.date}` : ''}</div>
                      </div>
                      <div style={{ fontSize: 14.5, fontWeight: 900, color: '#16A34A', whiteSpace: 'nowrap' }}>+ {Math.round(h.total).toLocaleString('cs-CZ')} Kč</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })()}

        {tenantTab === 'contracts' && (
        <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
          <SectionHeader icon="📄" tone="blue" title="Platné smlouvy" meta={`${activeContracts.length}×`} />
          <div style={{ padding: '14px 16px' }}>
            {activeContracts.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <FirmRentSummary rows={tenantRentsByFirm(activeContracts, assets, firms)} large />
              </div>
            )}
            {activeContracts.length === 0 ? (
              <EmptyState compact icon="📄" title="Žádná platná smlouva" text="Tento kontakt aktuálně nic nepronajímá." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                {(() => {
                  const typeIcon  = { residential: '🏠', commercial: '🏢', ads: '📢', parking: '🅿️', land: '🌳', vehicle: '🚗', service: '🤝', ostatni: '📄' }
                  const typeLabel = { residential: 'Bytová jednotka', commercial: 'Komerční prostor', ads: 'Reklamní plocha', parking: 'Parkovací stání', land: 'Pozemek / plocha', vehicle: 'Auto', service: 'Servisní smlouva', ostatni: 'Ostatní' }
                  // Barvy typu předmětu – jedna sada pro celou aplikaci (styles.css, i tmavý režim)
                  const typeColor = { residential: 'var(--asset-residential-accent)', commercial: 'var(--asset-commercial-accent)', ads: 'var(--asset-ads-accent)', parking: 'var(--asset-parking-accent)', ostatni: 'var(--asset-ostatni-accent)' }
                  const typeBg    = { residential: 'var(--asset-residential-bg)', commercial: 'var(--asset-commercial-bg)', ads: 'var(--asset-ads-bg)', parking: 'var(--asset-parking-bg)', ostatni: 'var(--asset-ostatni-bg)' }
                  const typeBdr   = { residential: 'var(--asset-residential-border)', commercial: 'var(--asset-commercial-border)', ads: 'var(--asset-ads-border)', parking: 'var(--asset-parking-border)', ostatni: 'var(--asset-ostatni-border)' }
                  const displayItems = []
                  const seenGroups = new Set()
                  for (const c of activeContracts) {
                    if (c.groupLabel) {
                      if (!seenGroups.has(c.groupLabel)) {
                        seenGroups.add(c.groupLabel)
                        displayItems.push({ kind: 'group', label: c.groupLabel, contracts: activeContracts.filter(x => x.groupLabel === c.groupLabel) })
                      }
                    } else {
                      displayItems.push({ kind: 'single', contract: c })
                    }
                  }
                  const renderItem = (item, idx) => {
                    if (item.kind === 'group') {
                      const totalRent = item.contracts.reduce((s, c) => s + effectiveToday(c).rent, 0)
                      const firstC = item.contracts[0]
                      const firstAsset = assets.find(a => a.id === firstC?.assetId)
                      const effSub = firstC ? contractSubject(firstC, assets) : (firstAsset?.subject || '')
                      const groupDph = firstC?.vatExempt === 2 ? true : firstC?.vatExempt === 1 ? false : (billingGroups.find(g => firmOf(effSub) === g.val)?.isVatPayer ?? true)
                      const groupAssetType = firstAsset?.type || 'parking'
                      const groupIcon = groupAssetType === 'ads' ? '📢' : groupAssetType === 'commercial' ? '🏢' : '🅿️'
                      const groupTypeLabel = groupAssetType === 'ads' ? 'Skupina reklamních ploch' : groupAssetType === 'commercial' ? 'Skupina komerčních prostor' : 'Skupina parkovacích stání'
                      return (
                        <div key={item.label} style={{ background: 'var(--tone-blue-soft)', border: '1px solid var(--tone-blue-border)', borderRadius: 14, overflow: 'hidden' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid var(--tone-blue-border)' }}>
                            <div style={{ width: 36, height: 36, borderRadius: 9, background: 'var(--bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, flexShrink: 0 }}>{groupIcon}</div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--tone-blue-text)' }}>{item.label}</div>
                              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 1 }}>{groupTypeLabel} · {item.contracts.length} smluv</div>
                            </div>
                            <div style={{ textAlign: 'right', flexShrink: 0 }}>
                              <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--price-netto)' }}>{totalRent.toLocaleString('cs-CZ')} Kč</div>
                              {groupDph && totalRent > 0 && <div style={{ fontSize: 11, color: 'var(--price-brutto)', fontWeight: 600 }}>{(totalRent * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč s DPH</div>}
                              <div style={{ fontSize: 10, color: 'var(--text3)' }}>celkem/měs.</div>
                            </div>
                          </div>
                          <div style={{ padding: '8px 16px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {item.contracts.map(c => {
                              const asset = assets.find(a => a.id === c.assetId)
                              const rent = effectiveToday(c).rent
                              return (
                                <div key={c.id} style={{ padding: '6px 10px', background: 'var(--bg)', borderRadius: 8, cursor: 'pointer', border: '1px solid var(--tone-blue-border)' }}
                                  onClick={() => onOpen('contract', c.id)}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div>
                                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--tone-blue-text)' }}>{asset?.unit || '?'}</div>
                                      {(c.start || c.end) && <div style={{ fontSize: 10.5, color: 'var(--text3)' }}>{c.start || '—'} → {c.end || 'na dobu neurčitou'}{tenancySince(c, contracts) ? ` · v nájmu od ${tenancySince(c, contracts)}` : ''}</div>}
                                    </div>
                                    <div style={{ textAlign: 'right' }}>
                                      <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--price-netto)' }}>{rent.toLocaleString('cs-CZ')} Kč</div>
                                      {groupDph && rent > 0 && <div style={{ fontSize: 10.5, color: 'var(--price-brutto)', fontWeight: 600 }}>{(rent * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč s DPH</div>}
                                    </div>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )
                    }
                    const c = item.contract
                    const asset = assets.find(a => a.id === c.assetId)
                    const aType = asset?.type || 'residential'
                    const col = typeColor[aType] || 'var(--text)'
                    const bg  = typeBg[aType]  || 'var(--bg2)'
                    const bdr = typeBdr[aType] || 'var(--border)'
                  const isDphSubject = contractVatPayer(c, assets, billingGroups)
                  const showDph = (aType === 'commercial' || aType === 'ads' || aType === 'parking' || aType === 'land' || aType === 'vehicle' || aType === 'service' || aType === 'ostatni') && isDphSubject
                  const _eff = effectiveToday(c)
                  const rent = _eff.rent + (aType === 'residential' ? _eff.parking : 0)
                  const deposit = _eff.deposit
                  const depositWater = _eff.depositWater
                  return (
                    <div key={c.id}
                      style={{ background: bg, border: `1px solid ${bdr}`, borderRadius: 14, overflow: 'hidden', cursor: 'pointer', transition: 'transform 0.15s, box-shadow 0.15s' }}
                      onClick={() => onOpen('contract', c.id)}
                      onMouseOver={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = `0 8px 24px rgba(0,0,0,0.1)` }}
                      onMouseOut={e => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = '' }}
                    >
                      {/* Header */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: `1px solid ${bdr}`, background: `${bg}` }}>
                        <div style={{ width: 36, height: 36, borderRadius: 9, background: 'var(--bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, flexShrink: 0 }}>{typeIcon[aType] || '📄'}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 800, color: col, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{asset?.unit || 'Neznámý předmět'}</div>
                          <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 1 }}>{typeLabel[aType]} · {asset?.subject || ''}</div>
                        </div>
                        <div style={{ fontSize: 10, fontWeight: 700, color: col, background: 'var(--bg)', padding: '3px 10px', borderRadius: 20, border: `1px solid ${bdr}`, flexShrink: 0 }}>Otevřít →</div>
                      </div>
                      {/* Finanční řádky */}
                      <div style={{ padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {/* V nájmu od (auta a pozemky: Smlouva platná od = začátek smlouvy) */}
                        {(() => {
                          const contractOnly = CONTRACT_ONLY_TYPES.includes(aType)
                          const since = contractOnly ? c.start : tenancySince(c, contracts)
                          return since && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600 }}>{contractOnly ? 'Smlouva platná od' : 'V nájmu od'}</span>
                              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>{since}</span>
                            </div>
                          )
                        })()}
                        {/* Nájemné */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600 }}>
                            {showDph ? 'Nájemné bez DPH' : 'Nájemné'}
                            {['Čtvrtletně','Pololetně','Ročně'].includes(c.paymentFrequency) && (
                              <span style={{ fontWeight: 400, fontSize: 10, display: 'block', marginTop: 1 }}>
                                {{ 'Čtvrtletně': 'čtvrtletní', 'Pololetně': 'pololetní', 'Ročně': 'roční' }[c.paymentFrequency]}
                              </span>
                            )}
                          </span>
                          <div style={{ textAlign: 'right' }}>
                            <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--price-netto)' }}>{rent.toLocaleString('cs-CZ')} Kč</span>
                            {['Čtvrtletně','Pololetně','Ročně'].includes(c.paymentFrequency) && rent > 0 && (() => {
                              const pLen = { 'Čtvrtletně': 3, 'Pololetně': 6, 'Ročně': 12 }[c.paymentFrequency]
                              return <div style={{ fontSize: 10, color: 'var(--text3)', marginTop: 1 }}>= {(rent / pLen).toLocaleString('cs-CZ', { maximumFractionDigits: 0 })} Kč/měs.</div>
                            })()}
                          </div>
                        </div>
                        {showDph && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: 11, color: 'var(--text3)' }}>s DPH 21 %</span>
                            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--price-brutto)' }}>{(rent * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                          </div>
                        )}
                        {/* Celkové nájemné za dobu smlouvy */}
                        {c.rentTotal > 0 && ['Čtvrtletně','Pololetně','Ročně'].includes(c.paymentFrequency) && (
                          <>
                            <div style={{ height: 1, background: bdr, margin: '2px 0' }} />
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: 11, color: 'var(--text3)' }}>Celkem za dobu smlouvy</span>
                              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text3)' }}>{Number(c.rentTotal).toLocaleString('cs-CZ')} Kč</span>
                            </div>
                          </>
                        )}
                        {/* Zálohy energie */}
                        {(aType === 'residential' || aType === 'commercial') && deposit > 0 && (
                          <>
                            <div style={{ height: 1, background: bdr, margin: '2px 0' }} />
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600 }}>{showDph ? 'Zálohy energie bez DPH' : 'Zálohy energií a služeb'}</span>
                              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--price-netto)' }}>{deposit.toLocaleString('cs-CZ')} Kč</span>
                            </div>
                            {showDph && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ fontSize: 11, color: 'var(--text3)' }}>s DPH 21 %</span>
                                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--price-brutto)' }}>{(deposit * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                              </div>
                            )}
                          </>
                        )}
                        {/* Zálohy voda */}
                        {aType === 'commercial' && showDph && depositWater > 0 && (
                          <>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600 }}>Zálohy voda bez DPH</span>
                              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--price-netto)' }}>{depositWater.toLocaleString('cs-CZ')} Kč</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: 11, color: 'var(--text3)' }}>s DPH 12 %</span>
                              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--price-brutto)' }}>{(depositWater * 1.12).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                            </div>
                          </>
                        )}
                        {/* Paušální poplatek */}
                        {aType === 'commercial' && _eff.flatFee > 0 && (
                          <>
                            <div style={{ height: 1, background: bdr, margin: '2px 0' }} />
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600 }}>{showDph ? 'Paušál energií bez DPH' : 'Paušál energií a služeb'}</span>
                              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--price-netto)' }}>{_eff.flatFee.toLocaleString('cs-CZ')} Kč</span>
                            </div>
                            {showDph && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ fontSize: 11, color: 'var(--text3)' }}>s DPH 21 %</span>
                                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--price-brutto)' }}>{(_eff.flatFee * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                              </div>
                            )}
                          </>
                        )}
                        {/* Platnost */}
                        {(c.start || c.end) && (
                          <>
                            <div style={{ height: 1, background: bdr, margin: '2px 0' }} />
                            <div style={{ fontSize: 11, color: 'var(--text3)' }}>
                              Platnost: <strong style={{ color: 'var(--text2)' }}>{c.start || '—'}</strong> → <strong style={{ color: 'var(--text2)' }}>{c.end || 'na dobu neurčitou'}</strong>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  )
                  }
                  // Rozdělení podle pronajímatele: blok každé firmy s pruhem v barvě firmy a měsíčním součtem
                  const firmRows = tenantRentsByFirm(activeContracts, assets, firms)
                  const byFirm = []
                  for (const item of displayItems) {
                    const c0 = item.kind === 'group' ? item.contracts[0] : item.contract
                    const fname = firmOf(contractSubject(c0, assets))
                    let b = byFirm.find(x => x.name === fname)
                    if (!b) { b = { name: fname, items: [], n: 0 }; byFirm.push(b) }
                    b.items.push(item)
                    b.n += item.kind === 'group' ? item.contracts.length : 1
                  }
                  const firmIdx = (n) => { const k = (firms || []).findIndex(f => f.name === n); return k < 0 ? 999 : k }
                  byFirm.sort((a, b) => firmIdx(a.name) - firmIdx(b.name))
                  return byFirm.map(b => {
                    const f = (firms || []).find(x => x.name === b.name) || { name: b.name, short: b.name.slice(0, 3).toUpperCase(), color: 'slate' }
                    const fc = firmColors(f.color, theme)
                    const fr = firmRows.find(r => r.name === b.name)
                    const sumTxt = fr ? (fr.dph > 0 ? `${Math.round(fr.dph).toLocaleString('cs-CZ')} Kč bez DPH / měs.` : '') + (fr.dph > 0 && fr.noDph > 0 ? ' + ' : '') + (fr.noDph > 0 ? `${Math.round(fr.noDph).toLocaleString('cs-CZ')} Kč / měs.` : '') : ''
                    return (
                      <div key={b.name} style={{ border: `1.5px solid ${fc.mid}55`, borderRadius: 16, overflow: 'hidden', background: 'var(--bg)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: fc.bg, borderLeft: `7px solid ${fc.mid}`, borderBottom: `1.5px solid ${fc.mid}55` }}>
                          <FirmBadge firm={f} size={28} />
                          <div style={{ fontSize: 14.5, fontWeight: 800, color: fc.txt }}>{b.name}</div>
                          <div style={{ fontSize: 12, color: fc.sub, fontWeight: 600 }}>{b.n} {b.n === 1 ? 'smlouva' : b.n < 5 ? 'smlouvy' : 'smluv'}</div>
                          {sumTxt && <div style={{ marginLeft: 'auto', fontSize: 13.5, fontWeight: 900, color: fc.mid, whiteSpace: 'nowrap' }}>{sumTxt}</div>}
                        </div>
                        <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
                          {b.items.map(renderItem)}
                        </div>
                      </div>
                    )
                  })
                  })()
                }
              </div>
            )}
          </div>
        </div>
        )}

        {/* Záložka Dokumenty */}
        {tenantTab === 'docs' && renderDocsSection(defaultSubject)}

        {/* Akce s nájemcem – na záložce Přehled */}
        {tenantTab === 'overview' && !isReadOnly && <div style={{ display: 'flex', gap: 8, marginTop: 24, padding: '16px 0 4px', borderTop: '1px solid var(--border)' }}>
          <button
            className="btn btn-sm"
            style={{ flex: 1, background: 'var(--tone-amber-soft)', color: 'var(--tone-amber-text)', border: '1px solid var(--tone-amber-border)' }}
            onClick={() => setConfirmDialog({
              title: 'Archivovat nájemce?',
              text: `Nájemce „${tenants.find(x => x.id === id)?.name || ''}“ se přesune do archivu a zmizí z běžných přehledů.`,
              okLabel: 'Archivovat',
              onOk: () => { archiveTenant(id); onClose() },
            })}
          >
            📦 Archivovat
          </button>
          <button
            className="btn btn-sm"
            style={{ flex: 1, background: 'var(--tone-red-soft)', color: 'var(--tone-red-text)', border: '1px solid var(--tone-red-border)' }}
            onClick={() => setConfirmDialog({
              title: 'Smazat nájemce?',
              text: `„${t.name}" bude přesunut do koše. Odtud ho lze obnovit.`,
              danger: true, okLabel: 'Přesunout do koše',
              onOk: () => { deleteTenant(id); onClose() }
            })}
          >
            🗑 Přesunout do koše
          </button>
        </div>}

      </div>
    )
  }
  const renderAsset = () => {
    const a = assets.find(x => x.id === id)
    if (!a) return <div style={{ padding: '24px 32px' }}>Předmět nenalezen.</div>
    const activeContract = getCurrentAssetContract(contracts, id)
    const currentTenant = activeContract ? tenants.find(t => t.id === activeContract.tenantId) : null
    // Souběžné smlouvy více nájemců na jednom předmětu (např. Ostatní)
    const curList = currentAssetContracts(contracts, id)
    const multiCur = curList.length > 1
    const partyWord = a.type === 'ostatni' ? 'Smluvní strana' : (a.type === 'ads' || a.type === 'parking') ? 'Klient' : 'Nájemce'
    const curRent = (c) => { if (c.paymentFrequency === 'Zahrnuto v nájemném') return 0; const ev = getEffectiveValuesToday(c); return ev.rent + ev.parking + ev.flatFee }
    // Cena s DPH (jen smlouvy, kde pronajímatel účtuje DPH – contractShowsVat)
    const curVat = (c) => contractShowsVat(c, assets, billingGroups)
    const fmtVat = (n) => `s DPH ${(n * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč`

    const handleEditClick = () => {
      setFormData({
        subject: a.subject || '',
        unit: a.unit || '', size: a.size || '', floor: a.floor || '',
        format: a.format || '', notes: a.notes || '',
        dueDay: activeContract?.dueDay || '15. den v měsíci',
        dueDayCustom: activeContract?.dueDayCustom || '',
        terminationMonths: activeContract?.terminationMonths || '',
        renewalMethod: activeContract?.renewalMethod || 'Formou dodatku',
        invoiceDue: activeContract?.invoiceDue || '',
        valorizationEnabled: activeContract?.valorizationEnabled || false,
        valorizationDate: activeContract?.valorizationDate || '',
        contractVersion: activeContract?.contractVersion || '',
        occupants: activeContract?.occupants || '',
        permanentResidents: activeContract?.permanentResidents || '',
      })
      setIsEditing(true)
    }

    const handleSave = (e) => {
      e.preventDefault()
      const { subject: newSubject, ...rest } = formData
      if (!newSubject || newSubject === a.subject) {
        updateAsset(id, rest)
        setIsEditing(false)
        return
      }
      // Přesun do jiné sekce: typ předmětu = typ sekce; pronajímatel = firma sekce
      const newType = assetTypeOfSection(subjectData.find(s => s.name === newSubject)?.assetType)
      const firmChange = firmOf(newSubject) !== firmOf(a.subject)
      const assetContracts = contracts.filter(c => c.assetId === id)
      if (firmChange && assetContracts.some(c => c.groupLabel)) {
        showToast('Předmět má smlouvu ve skupině plateb – před přesunem k jiné firmě ji ze skupiny vyřaď.')
        return
      }
      confirmAction({
        title: 'Přesunout předmět?',
        text: `„${a.unit}“ se přesune do sekce ${newSubject}${newType !== a.type ? ` (${ASSET_TYPES[newType]?.label || newType})` : ''}. Pronajímatelem bude ${firmOf(newSubject)}. Smlouvy (${assetContracts.length}), platby i dokumenty zůstanou u předmětu.`,
        okLabel: 'Přesunout',
        onOk: async () => { if (await moveAsset(id, { ...rest, subject: newSubject, type: newType })) setIsEditing(false) },
      })
    }

    // Sekce = pronajímatel; změna sekce = přesun předmětu (i do jiného typu, např. z Ostatní do Aut)
    const sectionSelect = (
      <div>
        <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Sekce (pronajímatel)</label>
        <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.subject || a.subject} onChange={e => setFormData({ ...formData, subject: e.target.value })}>
          {firms.map(f => (
            <optgroup key={f.name} label={`${f.short} · ${f.name}`}>
              {f.sections.map(s => <option key={s} value={s}>{ASSET_TYPES[assetTypeOfSection(subjectData.find(x => x.name === s)?.assetType)]?.icon} {s}</option>)}
            </optgroup>
          ))}
        </select>
        {formData.subject && formData.subject !== a.subject && (
          <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--tone-amber-text)', marginTop: 4 }}>Po uložení se předmět přesune – potvrdíš v dalším kroku.</div>
        )}
      </div>
    )

    if (isEditing) {
      if (a.type === 'ostatni') {
        return (
          <form onSubmit={handleSave} style={{ padding: '24px 32px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8, color: 'var(--text)' }}>Úprava záznamu</div>
            {sectionSelect}
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Název *</label>
              <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.unit} onChange={e => setFormData({...formData, unit: e.target.value})} required autoFocus />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Stručný popis</label>
              <textarea className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', height: 90, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }}
                value={formData.notes} onChange={e => setFormData({...formData, notes: e.target.value})} />
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setIsEditing(false)}>Zrušit</button>
              <button type="submit" className="btn btn-primary">Uložit změny</button>
            </div>
          </form>
        )
      }
      return (
        <form onSubmit={handleSave} style={{ padding: '24px 32px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8, color: 'var(--text)' }}>Úprava parametrů</div>
          {sectionSelect}
          <div>
            <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Název jednotky / plochy *</label>
            <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.unit} onChange={e => setFormData({...formData, unit: e.target.value})} required autoFocus />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {(a.type !== 'parking' && a.type !== 'vehicle' && a.type !== 'service') && (
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>{a.type === 'land' ? 'Výměra' : 'Velikost'}</label>
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.size} onChange={e => setFormData({...formData, size: e.target.value})} />
              </div>
            )}
            {a.type === 'residential' || a.type === 'commercial' ? (
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Podlaží</label>
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.floor} onChange={e => setFormData({...formData, floor: e.target.value})} />
              </div>
            ) : null}
            {a.type === 'ads' || a.type === 'land' || a.type === 'vehicle' ? (
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>{a.type === 'vehicle' ? 'SPZ' : 'Umístění'}</label>
                <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.format} onChange={e => setFormData({...formData, format: e.target.value})} />
              </div>
            ) : null}
          </div>
          {(a.type === 'parking' || a.type === 'land' || a.type === 'vehicle' || a.type === 'service') && (
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>{a.type === 'service' ? 'Popis služby / poznámka' : 'Poznámka'}</label>
              <textarea className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', height: 80, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }}
                placeholder={a.type === 'parking' ? 'Volitelná poznámka k parkovacímu stání…' : 'Volitelná poznámka…'}
                value={formData.notes || ''} onChange={e => setFormData({...formData, notes: e.target.value})} />
            </div>
          )}
          <div>
            <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Den splatnosti</label>
            <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }}
              value={formData.dueDay === 'Vlastní' || formData.dueDay === '15. den v měsíci' || formData.dueDay === DUE_PREPAID || formData.dueDay === 'Dle vystavené faktury' || formData.dueDay === 'Konkrétní datum' ? formData.dueDay : 'Vlastní'}
              onChange={e => setFormData({...formData, dueDay: e.target.value, dueDayCustom: ''})}>
              <option value="15. den v měsíci">15. den v měsíci</option>
              <option value={DUE_PREPAID}>{DUE_PREPAID}</option>
              <option value="Dle vystavené faktury">Dle vystavené faktury</option>
              <option value="Konkrétní datum">Konkrétní datum (vždy stejný den v roce)…</option>
              <option value="Vlastní">Vlastní text…</option>
            </select>
            {formData.dueDay === 'Vlastní' && (
              <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', marginTop: 8 }}
                placeholder="např. 1. den v měsíci" value={formData.dueDayCustom || ''} onChange={e => setFormData({...formData, dueDayCustom: e.target.value})} />
            )}
            {formData.dueDay === 'Konkrétní datum' && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 4 }}>Den a měsíc (rok se ignoruje — platí každý rok):</div>
                <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }}
                  value={(() => { const parts = (formData.dueDayCustom || '').replace(/\.$/, '').split('.'); return parts.length >= 2 ? '2000-' + parts[1].trim().padStart(2,'0') + '-' + parts[0].trim().padStart(2,'0') : '2000-01-01' })()}
                  onChange={e => { const [,m,d] = e.target.value.split('-'); setFormData({...formData, dueDayCustom: parseInt(d) + '. ' + parseInt(m) + '.'}) }} />
                {formData.dueDayCustom && <div style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 700, marginTop: 5 }}>Splatnost: vždy do {formData.dueDayCustom} daného roku</div>}
              </div>
            )}
          </div>

          <div style={{ padding: '14px 16px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
            <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', marginBottom: 12, letterSpacing: '0.5px' }}>Podmínky smlouvy</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Výpovědní lhůta</label>
                <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.terminationMonths || ''} onChange={e => setFormData({...formData, terminationMonths: e.target.value})}>
                  <option value="">— Nevyplněno —</option>
                  {[1,2,3,4,5,6,9,12].map(m => <option key={m} value={m}>{m} {m === 1 ? 'měsíc' : m < 5 ? 'měsíce' : 'měsíců'} před koncem</option>)}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Způsob prodloužení smlouvy</label>
                <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.renewalMethod || 'Formou dodatku'} onChange={e => setFormData({...formData, renewalMethod: e.target.value})}>
                  <option value="Formou dodatku">Formou dodatku</option>
                  <option value="Formou nové smlouvy">Formou nové smlouvy</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Splatnost faktury</label>
                <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.invoiceDue || 'Do 15. dne v měsíci'} onChange={e => setFormData({...formData, invoiceDue: e.target.value})}>
                  <option value="Do 15. dne v měsíci">Do 15. dne v měsíci</option>
                  <option value="Dle vystavené faktury">Dle vystavené faktury</option>
                </select>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: formData.valorizationEnabled ? 10 : 0 }}>
              <input type="checkbox" id="edit-val" checked={!!formData.valorizationEnabled} onChange={e => setFormData({...formData, valorizationEnabled: e.target.checked})} style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--accent)' }} />
              <label htmlFor="edit-val" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', cursor: 'pointer' }}>Valorizace nájemného je možná</label>
            </div>
            {formData.valorizationEnabled && (
              <div style={{ marginTop: 8 }}>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Datum poslední valorizace</label>
                <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.valorizationDate || ''} onChange={e => setFormData({...formData, valorizationDate: e.target.value})} />
              </div>
            )}
          </div>

          {/* Verze smlouvy + obsazenost — pro bytové jednotky */}
          {a.type === 'residential' && (
            <div style={{ padding: '14px 16px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', marginBottom: 12, letterSpacing: '0.5px' }}>Počet osob a trvalé pobyty</div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Verze smlouvy</label>
                <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.contractVersion || ''} onChange={e => setFormData({...formData, contractVersion: e.target.value})}>
                  <option value="">— Nevyplněno —</option>
                  <option value="Nová verze smlouvy">Nová verze smlouvy</option>
                  <option value="Stará verze smlouvy">Stará verze smlouvy</option>
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Počet osob v bytě</label>
                  <input type="number" min="0" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.occupants || ''} onChange={e => setFormData({...formData, occupants: e.target.value})} placeholder="0" />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Z toho s trvalým bydlištěm</label>
                  <input type="number" min="0" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.permanentResidents || ''} onChange={e => setFormData({...formData, permanentResidents: e.target.value})} placeholder="0" />
                </div>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setIsEditing(false)}>Zrušit</button>
            <button type="submit" className="btn btn-primary">Uložit změny</button>
          </div>
        </form>
      )
    }

    return (
      <div style={{ padding: '24px 32px' }}>
        {/* ── Pás v barvě typu předmětu + záložky ── */}
        {(() => {
          const ts = assetTypeStyle(a.type)
          const isFreeNow = !activeContract && a.status === 'free'
          const aFirm = getFirm ? getFirm(a.subject) : null
          const tabs = [{ id: 'overview', label: 'Přehled' }, { id: 'contracts', label: 'Smlouvy' }, { id: 'docs', label: 'Dokumenty' }]
          // 4 klíčové údaje (jako detail smlouvy a nájemce) – z aktuální smlouvy předmětu
          const ac = activeContract
          const acIncluded = ac?.paymentFrequency === 'Zahrnuto v nájemném'
          const acEv = ac ? effectiveToday(ac) : null
          const acFreq = ac && ({ 'Čtvrtletně': 'Nájem / čtvrtletí', 'Pololetně': 'Nájem / pololetí', 'Ročně': 'Nájem / rok' }[ac.paymentFrequency]) || 'Nájem / měsíc'
          const nowD = new Date()
          const acSt = ac && !acIncluded ? (ac.groupLabel
            ? groupMonthStatus(ac.groupLabel, nowD.getFullYear(), nowD.getMonth(), { payments, contracts, assets }).status
            : contractMonthStatus(ac, nowD.getFullYear(), nowD.getMonth(), { payments, contracts, assets }).status) : null
          const kv = (label, value, color, onClick, sub) => (
            <div onClick={onClick} style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '8px 12px', cursor: onClick ? 'pointer' : 'default', minWidth: 0 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 3 }}>{label}</div>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: color || 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{value}</div>
              {sub && <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--price-brutto)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 }}>{sub}</div>}
            </div>
          )
          return (
            <div className="rf-tabs-head" style={{ marginBottom: 18 }}>
              <div style={{ background: ts.strong, borderRadius: 14, padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ fontSize: 26, flexShrink: 0 }}>{ts.icon}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'rgba(255,255,255,0.85)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ts.label}{aFirm ? ` · ${aFirm.name}` : ''}</div>
                  <div style={{ fontSize: 20, fontWeight: 800, color: '#fff', lineHeight: 1.25, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.unit}</div>
                </div>
                <StatusPill kind={isFreeNow ? 'free' : 'occupied'} text={isFreeNow ? 'Volné k pronájmu' : 'Pronajato'} style={{ boxShadow: '0 0 0 2px rgba(255,255,255,0.35)' }} />
                {floorPlans.some(fp => { try { return JSON.parse(fp.shapes || '[]').some(x => x.kind === 'unit' && x.assetId === a.id) } catch { return false } }) && (
                  <button onClick={() => requestFloorPlanFocus(a.id)} title="Otevřít půdorys se zvýrazněným prostorem"
                    style={{ background: 'rgba(255,255,255,0.2)', color: '#fff', border: '1px solid rgba(255,255,255,0.4)', borderRadius: 8, padding: '6px 12px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', flexShrink: 0 }}>📍 Na půdorysu</button>
                )}
                {!isReadOnly && (
                  <button onClick={handleEditClick} style={{ background: '#fff', color: ts.strong, border: 'none', borderRadius: 8, padding: '6px 12px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', flexShrink: 0 }}>Upravit</button>
                )}
              </div>
              {multiCur && (() => {
                const ends = curList.map(c => parseDate(c.end)).filter(Boolean).sort((x, y) => x - y)
                const nearest = ends.length ? curList.find(c => parseDate(c.end)?.getTime() === ends[0].getTime()).end : 'Na dobu neurčitou'
                return (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginTop: 10 }}>
                    {kv(partyWord, partiesLabel(curList.length, partyWord))}
                    {(() => {
                      const net = curList.reduce((t, c) => t + curRent(c), 0)
                      const allVat = curList.every(c => curVat(c) || !curRent(c))
                      const anyVat = curList.some(c => curVat(c) && curRent(c))
                      const gross = curList.reduce((t, c) => t + curRent(c) * (curVat(c) ? 1.21 : 1), 0)
                      return kv(anyVat && allVat ? 'Nájem celkem bez DPH' : 'Nájem celkem', `${net.toLocaleString('cs-CZ')} Kč`, null, undefined,
                        anyVat ? `s DPH ${gross.toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč` : null)
                    })()}
                    {kv('Smlouva do', nearest)}
                    {kv('Pronajímatel', aFirm ? aFirm.name : a.subject)}
                  </div>
                )
              })()}
              {a.type !== 'ostatni' && !multiCur && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginTop: 10 }}>
                  {kv('Nájemce', currentTenant ? currentTenant.name : '—', null, currentTenant ? () => onOpen('tenant', currentTenant.id) : undefined)}
                  {(() => {
                    const vat = ac && !acIncluded && curVat(ac)
                    const net = ac && !acIncluded ? acEv.rent + acEv.parking + acEv.flatFee : 0
                    return kv(vat ? `${acFreq} bez DPH` : acFreq, !ac ? '—' : acIncluded ? 'zahrnuto' : `${net.toLocaleString('cs-CZ')} Kč`, null, undefined, vat && net > 0 ? fmtVat(net) : null)
                  })()}
                  {kv('Smlouva do', !ac ? '—' : ac.end || 'Na dobu neurčitou')}
                  {kv('Tento měsíc', !acSt ? '—' : acSt === 'paid' ? '✓ Uhrazeno' : acSt === 'partial' ? '◐ Částečně' : '✕ Neuhrazeno',
                    !acSt ? null : acSt === 'paid' ? '#16A34A' : acSt === 'partial' ? '#D97706' : '#DC2626')}
                </div>
              )}
              {/* Záložky – neaktivní tmavý text na světlém, aktivní bílý text na barvě typu */}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 12, paddingBottom: 2, borderBottom: '1px solid var(--border)' }}>
                {tabs.map(tb => {
                  const on = assetTab === tb.id
                  return (
                    <button key={tb.id} onClick={() => setAssetTab(tb.id)} style={{
                      padding: '8px 18px', borderRadius: '10px 10px 0 0', fontSize: 13.5, fontWeight: 800, cursor: 'pointer',
                      background: on ? ts.strong : 'var(--bg2)', color: on ? '#fff' : 'var(--text)',
                      border: `1px solid ${on ? ts.strong : 'var(--border)'}`, borderBottom: 'none', marginBottom: -3,
                    }}>{tb.label}</button>
                  )
                })}
              </div>
            </div>
          )
        })()}

        {/* Záložka Smlouvy – všechny smlouvy na předmětu (aktuální i historie) */}
        {assetTab === 'contracts' && (() => {
          const list = contracts.filter(x => x.assetId === a.id)
            .sort((p, q) => (parseDate(q.start)?.getTime() || 0) - (parseDate(p.start)?.getTime() || 0))
          if (list.length === 0) return <div style={{ fontSize: 13, color: 'var(--text3)', fontStyle: 'italic' }}>Na tomto předmětu zatím není žádná smlouva.</div>
          return (<>
            {/* Vývoj nájmu – u Ostatní ne (na jednom předmětu může běžet víc smluv současně) */}
            {a.type !== 'ostatni' && <AssetRentHistory assetId={a.id} onOpen={onOpen} />}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {list.map(x => {
                const tn = tenants.find(tt => tt.id === x.tenantId)
                const ev = getEffectiveValuesToday(x)
                const st = contractStatus(x)
                return (
                  <div key={x.id} onClick={() => onOpen('contract', x.id)} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto auto', alignItems: 'center', gap: 12, padding: '10px 14px', background: 'var(--bg)', border: '1.5px solid var(--border)', borderRadius: 10, cursor: 'pointer' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14.5, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tn ? tn.name : '—'}</div>
                      <div style={{ fontSize: 12, color: 'var(--text3)' }}>{x.start || '?'} – {x.end || 'na dobu neurčitou'}</div>
                    </div>
                    <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap' }}>{x.paymentFrequency === 'Zahrnuto v nájemném' ? 'zahrnuto' : `${(ev.rent + ev.parking + ev.flatFee).toLocaleString('cs-CZ')} Kč`}</div>
                    <StatusPill kind={st.kind} text={st.text} size="sm" />
                  </div>
                )
              })}
            </div>
          </>)
        })()}

        {assetTab === 'overview' && (<>
        {/* Parametry – dlaždice (u Ostatní popis; Servisní smlouvy parametry nemají) */}
        {a.type !== 'service' && (() => {
          const params = a.type === 'ostatni' ? [] : [
            a.size && a.type !== 'parking' && [a.type === 'residential' ? 'Dispozice / plocha' : a.type === 'land' ? 'Výměra' : 'Plocha / rozměr', a.size],
            a.floor && ['Podlaží', a.floor],
            a.format && [a.type === 'vehicle' ? 'SPZ' : a.type === 'ads' || a.type === 'parking' || a.type === 'land' ? 'Umístění' : 'Formát', a.format],
            a.balcony && ['Balkón / terasa', `${a.balcony} m²`],
            a.commerceType && ['Typ provozu', a.commerceType],
          ].filter(Boolean)
          return (
            <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginBottom: 16 }}>
              <SectionHeader icon={a.type === 'ostatni' ? '📄' : '📐'} tone="green" title={a.type === 'ostatni' ? 'Popis' : 'Parametry'} />
              {a.type === 'ostatni' ? (
                <div style={{ padding: '10px 16px', fontSize: 13, color: a.notes ? 'var(--text)' : 'var(--text3)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{a.notes || 'Bez popisu.'}</div>
              ) : params.length ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, padding: '12px 14px' }}>
                  {params.map(([label, value]) => (
                    <div key={label} style={{ background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 10, padding: '8px 12px', minWidth: 0 }}>
                      <div style={{ fontSize: 10, color: 'var(--tone-green-text)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 3 }}>{label}</div>
                      <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)', overflowWrap: 'anywhere' }}>{value}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ padding: '10px 16px', fontSize: 12.5, color: 'var(--text3)' }}>Bez parametrů – doplníš přes Upravit.</div>
              )}
            </div>
          )
        })()}

        {/* Víc souběžných smluv – seznam, klik = detail smlouvy */}
        {multiCur && (
        <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginBottom: 16 }}>
          <SectionHeader icon="👥" tone="blue" title={`Platné smlouvy (${curList.length})`} />
          {curList.map((c, i) => {
            const t = tenants.find(x => x.id === c.tenantId)
            return (
              <div key={c.id} onClick={() => onOpen('contract', c.id)}
                style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr) auto auto', gap: 12, alignItems: 'center', padding: '10px 16px', cursor: 'pointer', borderTop: i ? '1px solid var(--border)' : 'none' }}>
                <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t?.name || 'Neznámý'}</span>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text2)', whiteSpace: 'nowrap' }}>{c.end ? `do ${c.end}` : 'na dobu neurčitou'}</span>
                <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', textAlign: 'right' }}>
                  {c.paymentFrequency === 'Zahrnuto v nájemném' ? 'zahrnuto' : `${curRent(c).toLocaleString('cs-CZ')} Kč`}
                  {curVat(c) && curRent(c) > 0 && <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--price-brutto)' }}>{fmtVat(curRent(c))}</div>}
                </span>
                <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--accent)' }}>›</span>
              </div>
            )
          })}
        </div>
        )}

        {/* Aktuální nájemce */}
        {!multiCur && (
        <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginBottom: 16 }}>
          <SectionHeader icon="👤" tone="blue" title="Aktuální nájemce"
            actions={!isReadOnly && activeContract && activeContract.status === 'active' && (
              <button className="btn btn-sm btn-tone-blue" onClick={() => setChangeFor(activeContract)}>👤 Změna nájemce</button>
            )} />
          {currentTenant && activeContract ? (() => {
            const words = (currentTenant.name || '').replace(/,|s\.\s*r\.\s*o\.|a\.\s*s\.|spol\./gi, ' ').trim().split(/\s+/).filter(Boolean)
            const ini = currentTenant.initials || (words.length ? ((words[0][0] || '') + (words[1]?.[0] || words[0][1] || '')).toUpperCase() : '??')
            return (
              <div onClick={() => onOpen('contract', activeContract.id)} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', cursor: 'pointer' }}>
                <span style={{ width: 40, height: 40, borderRadius: 11, background: 'var(--accent)', color: '#fff', fontSize: 14, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{ini}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{currentTenant.name}</div>
                  {CONTRACT_ONLY_TYPES.includes(a.type) ? (<>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text2)' }}>Smlouva platná od {activeContract.start || '?'}</div>
                    <div style={{ fontSize: 12, color: 'var(--text3)' }}>
                      {activeContract.end ? `do ${activeContract.end}` : 'na dobu neurčitou'}{activeContract.dueDay === DUE_PREPAID ? ' · splatnost předem' : ''}
                    </div>
                  </>) : (<>
                  {(() => {
                    const since = tenancySince(activeContract, contracts)
                    return since && <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text2)' }}>V nájmu od {since}</div>
                  })()}
                  <div style={{ fontSize: 12, color: 'var(--text3)' }}>
                    smlouva {activeContract.start || '?'} – {activeContract.end || 'na dobu neurčitou'}{activeContract.dueDay === DUE_PREPAID ? ' · splatnost předem' : ''}
                  </div>
                  </>)}
                </div>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--accent)', whiteSpace: 'nowrap' }}>Otevřít smlouvu ›</span>
              </div>
            )
          })() : (
            <div style={{ padding: 10 }}><EmptyState compact good icon="🟢" title="Volné k pronájmu" text={(() => {
              const fs = assetFreeSince(contracts, a.id)
              if (!fs) return 'Na předmětu teď neběží žádná smlouva.'
              const d = fs.days
              return `Volné od ${fs.date}${d > 0 ? ` (${d} ${d === 1 ? 'den' : d < 5 ? 'dny' : 'dní'})` : ''} – na předmětu teď neběží žádná smlouva.`
            })()} /></div>
          )}
        </div>
        )}

        </>)}

        {/* Záložka Dokumenty */}
        {assetTab === 'docs' && renderDocsSection(a.subject)}

        {assetTab === 'overview' && (<>
        {(a.type === 'parking' || a.type === 'land' || a.type === 'vehicle' || a.type === 'service') && (
          <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <SectionHeader icon="📝" tone="gray" title={a.type === 'service' ? 'Popis služby' : 'Poznámka'} />
            <div style={{ padding: '10px 16px', fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap', color: a.notes ? 'var(--text)' : 'var(--text3)' }}>
              {a.notes || 'Bez poznámky – doplníš přes Upravit.'}
            </div>
          </div>
        )}

        {!isReadOnly && <div style={{ display: 'flex', gap: 8, marginTop: 24, padding: '16px 0 4px', borderTop: '1px solid var(--border)' }}>
          <button
            className="btn btn-sm"
            style={{ flex: 1, background: 'var(--tone-blue-soft)', color: 'var(--tone-blue-text)', border: '1px solid var(--tone-blue-border)' }}
            onClick={async () => {
              const newId = await addAsset({
                type: a.type,
                subject: a.subject,
                unit: `${a.unit} (kopie)`,
                size: a.size || '',
                floor: a.floor || '',
                format: a.format || '',
                status: 'free',
                balcony: a.balcony || null,
                commerceType: a.commerceType || null,
                notes: a.notes || null,
              })
              if (newId) { onClose(); setTimeout(() => onOpen('asset', newId), 200) }
            }}
          >
            ⧉ Duplikovat
          </button>
          <button
            className="btn btn-sm"
            style={{ flex: 1, background: 'var(--tone-amber-soft)', color: 'var(--tone-amber-text)', border: '1px solid var(--tone-amber-border)' }}
            onClick={() => setConfirmDialog({
              title: 'Archivovat předmět nájmu?',
              text: `Předmět „${assets.find(x => x.id === id)?.unit || ''}“ se přesune do archivu a zmizí z běžných přehledů.`,
              okLabel: 'Archivovat',
              onOk: () => { archiveAsset(id); onClose() },
            })}
          >
            📦 Archivovat
          </button>
          <button
            className="btn btn-sm"
            style={{ flex: 1, background: 'var(--tone-red-soft)', color: 'var(--tone-red-text)', border: '1px solid var(--tone-red-border)' }}
            onClick={() => setConfirmDialog({
              title: 'Smazat předmět nájmu?',
              text: `„${a.unit}" bude přesunut do koše. Odtud ho lze obnovit.`,
              danger: true, okLabel: 'Přesunout do koše',
              onOk: () => { deleteAsset(id); onClose() }
            })}
          >
            🗑 Přesunout do koše
          </button>
        </div>}
        </>)}

      </div>
    )
  }

  // ── KARTA SMLOUVY ──
  const renderContract = () => {
    const c = contracts.find(x => x.id === id)
    if (!c) return <div style={{ padding: '24px 32px' }}>Smlouva nenalezena.</div>
    
    const t = tenants.find(x => x.id === c.tenantId)
    const a = assets.find(x => x.id === c.assetId)
    const isDphSubject = contractVatPayer(c, assets, billingGroups)
    const isMetropoleParkingAsset = (parkingBillingOptions[0]?.label ? a?.subject === parkingBillingOptions[0].label : false)
    const isMetropoleAdsAsset = (adsBillingOptions[0]?.label ? a?.subject === adsBillingOptions[0].label : false)
    // isDphSubject pro edit formulář (reaguje na živý výběr billingSubject)
    const formIsDphSubject = contractVatPayer({ ...c, billingSubject: formData.billingSubject, vatExempt: formData.vatExempt || 0 }, assets, billingGroups)

    const czToIso = (cz) => {
      if (!cz) return ''
      const parts = cz.split('.').map(p => p.trim())
      if (parts.length === 3) return `${parts[2]}-${parts[1].padStart(2,'0')}-${parts[0].padStart(2,'0')}`
      return ''
    }
    const isoToCz = (iso) => {
      if (!iso) return ''
      const [y, m, d] = iso.split('-')
      if (!y || !m || !d) return iso
      return `${parseInt(d)}. ${parseInt(m)}. ${y}`
    }

    const subtractMonthsFromDate = (czDate, months) => {
      const parts = czDate.split('.').map(p => p.trim())
      if (parts.length !== 3) return null
      let d = parseInt(parts[0]) - 1
      let m = parseInt(parts[1]) - 1
      let y = parseInt(parts[2])
      if (d < 1) { m--; if (m < 0) { m = 11; y-- }; d = new Date(y, m + 1, 0).getDate() }
      m -= parseInt(months)
      while (m < 0) { m += 12; y-- }
      const lastDay = new Date(y, m + 1, 0).getDate()
      d = Math.min(d, lastDay)
      return `${d}. ${m + 1}. ${y}`
    }
    const computeTerminationDate = (endCz, months) => {
      if (!endCz || !months) return null
      return subtractMonthsFromDate(endCz, months)
    }

    const handleEditClick = () => {
      setFormData({
        rent: c.rent || 0,
        deposit: c.deposit || 0,
        depositWater: c.depositWater || 0,
        cauce: c.cauce || 0,
        parking: c.parking || 0,
        start: czToIso(c.start),
        end: czToIso(c.end),
        openEnd: !c.end, // smlouva bez konce = na dobu neurčitou
        dueDay: (() => {
          const d = c.dueDay || '15. den v měsíci'
          if (d === '15. den v měsíci' || d === DUE_PREPAID || d === 'Dle vystavené faktury') return d
          if (/^\d+\.\s*\d+\.?$/.test(d.trim())) return 'Konkrétní datum'
          return 'Vlastní'
        })(),
        dueDayCustom: (() => {
          const d = c.dueDay || ''
          if (/^\d+\.\s*\d+\.?$/.test(d.trim())) return d  // Konkrétní datum
          if (d === '15. den v měsíci' || d === DUE_PREPAID || d === 'Dle vystavené faktury' || !d) return ''
          return d  // Vlastní text
        })(),
        terminationMonths: c.terminationMonths ? String(c.terminationMonths) : '',
        renewalMethod: c.renewalMethod || 'Formou dodatku',
        valorizationEnabled: !!(c.valorizationEnabled),
        valorizationDate: c.valorizationDate ? czToIso(c.valorizationDate) : '',
        invoiceDue: c.invoiceDue || '',
        contractVersion: c.contractVersion || '',
        occupants: c.occupants != null ? String(c.occupants) : '',
        permanentResidents: c.permanentResidents != null ? String(c.permanentResidents) : '',
        paymentFrequency: c.paymentFrequency || 'Měsíčně',
        calendarYearBilling: !!c.calendarYearBilling,
        coResidents: c.coResidents || '',
        contractNotes: c.contractNotes || '',
        includedParkingEnabled: !!(c.includedParkingSpots && c.includedParkingSpots > 0),
        includedParkingSpots: c.includedParkingSpots ? String(c.includedParkingSpots) : '',
        includedParkingRent: (c.includedParkingSpots > 0 && c.parking) ? String(c.parking) : '',
        billingSubject: (() => {
          // Pro ads/parking assety mimo DPH-plátce billingSubject nemá smysl — vymazat
          if ((a?.type === 'ads' || a?.type === 'parking') && !(adsBillingOptions[0]?.label ? firmOf(a?.subject) === firmOf(adsBillingOptions[0].label) : false)) return ''
          return c.billingSubject || ''
        })(),
        vatExempt: c.vatExempt || 0,
        groupLabel: c.groupLabel || '',
        autoRenewalType: c.autoRenewalType || '',
        energySettlements: c.energySettlements ? [...c.energySettlements] : [],
        handoverDate: c.handoverDate ? czToIso(c.handoverDate) : '',
        tenancySince: c.tenancySince ? czToIso(c.tenancySince) : '',
        flatFee: c.flatFee ? String(c.flatFee) : '',
        flatFeeEnabled: !!(c.flatFee && c.flatFee > 0),
        rentTotal: c.rentTotal ? String(c.rentTotal) : '',
      })
      setIsEditing(true)
    }

    const handleSave = (e) => {
      e.preventDefault()
      // Striktní oddělení firem: název skupiny nesmí patřit jiné firmě
      const conflict = groupLabelConflict(formData.groupLabel, c.assetId, formData.billingSubject !== undefined ? (formData.billingSubject || null) : c.billingSubject, id)
      if (conflict) { showToast(`Skupina „${formData.groupLabel}“ už patří firmě ${conflict}. Zvol jiný název skupiny.`); return }
      updateContract(id, { 
        rent: Number(formData.rent), 
        deposit: Number(formData.deposit), 
        depositWater: Number(formData.depositWater) || 0,
        cauce: Number(formData.cauce),
        parking: (a?.type === 'residential' && formData.includedParkingEnabled) ? (Number(formData.includedParkingRent) || 0) : Number(formData.parking || 0),
        start: isoToCz(formData.start), 
        end: formData.openEnd ? '' : isoToCz(formData.end),
        dueDay: (formData.dueDay === 'Vlastní' || formData.dueDay === 'Konkrétní datum') ? formData.dueDayCustom : formData.dueDay,
        terminationMonths: formData.terminationMonths ? parseInt(formData.terminationMonths) : null,
        renewalMethod: formData.renewalMethod || null,
        valorizationEnabled: formData.valorizationEnabled ? 1 : 0,
        // Byty: „Poslední navýšení nájemného“ (bez zaškrtávátka), komerční: jen se sjednanou valorizací
        valorizationDate: (a?.type === 'residential' || formData.valorizationEnabled) && formData.valorizationDate ? isoToCz(formData.valorizationDate) : null,
        invoiceDue: formData.invoiceDue || null,
        contractVersion: formData.contractVersion || null,
        occupants: formData.occupants ? parseInt(formData.occupants) : null,
        permanentResidents: formData.permanentResidents ? parseInt(formData.permanentResidents) : null,
        paymentFrequency: formData.paymentFrequency || null,
        calendarYearBilling: !!(formData.paymentFrequency === 'Ročně' && formData.calendarYearBilling),
        coResidents: formData.coResidents || null,
        contractNotes: formData.contractNotes || null,
        energySettlements: formData.energySettlements || [],
        handoverDate: formData.handoverDate ? isoToCz(formData.handoverDate) : null,
        tenancySince: formData.tenancySince ? isoToCz(formData.tenancySince) : null,
        includedParkingSpots: formData.includedParkingEnabled ? (parseInt(formData.includedParkingSpots) || 0) : 0,
        billingSubject: formData.billingSubject || null,
        vatExempt: formData.vatExempt || 0,
        groupLabel: formData.groupLabel || null,
        autoRenewalType: formData.autoRenewalType || null,
        flatFee: formData.flatFeeEnabled ? (Number(formData.flatFee) || 0) : 0,
        rentTotal: Number(formData.rentTotal) || 0,
      })
      setIsEditing(false)
    }

    if (isEditing) {
      return (
        <form onSubmit={handleSave} style={{ padding: '24px 32px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8, color: 'var(--text)' }}>Úprava smlouvy</div>

          {(isMetropoleParkingAsset || isMetropoleAdsAsset || a?.type === 'ostatni') && (
            <div style={{ padding: '12px 14px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', letterSpacing: '0.5px', marginBottom: 10 }}>Pronajímatel</div>
              {a?.type === 'ostatni' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 4 }}>Vyberte, za který subjekt je smlouva uzavírána. Ovlivňuje DPH a zaúčtování příjmů.</div>
                  {[
                    ...billingGroups,
                  ].map(({ val, label, sub }) => {
                    const selected = (formData.billingSubject || '') === val
                    return (
                      <button key={val} type="button" onClick={() => setFormData({...formData, billingSubject: val})}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px',
                          borderRadius: 10, cursor: 'pointer', textAlign: 'left',
                          border: selected ? '2px solid var(--accent)' : '2px solid var(--border)',
                          background: selected ? 'rgba(18,101,74,0.07)' : 'var(--bg)',
                        }}>
                        <div style={{ width: 16, height: 16, borderRadius: '50%', border: `2px solid ${selected ? 'var(--accent)' : 'var(--border)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          {selected && <div style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--accent)' }} />}
                        </div>
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 700, color: selected ? 'var(--accent)' : 'var(--text)' }}>{label}</div>
                          <div style={{ fontSize: 10, color: 'var(--text3)' }}>{sub}</div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 8 }}>
                  {(isMetropoleParkingAsset ? [
                    ...parkingBillingOptions,
                  ] : [
                    ...adsBillingOptions,
                  ]).map(({ val, label, sub }) => {
                    const selected = (formData.billingSubject || '') === val
                    return (
                      <button key={val} type="button" onClick={() => setFormData({...formData, billingSubject: val})}
                        style={{
                          flex: 1, display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px',
                          borderRadius: 10, cursor: 'pointer', textAlign: 'left',
                          border: selected ? '2px solid var(--accent)' : '2px solid var(--border)',
                          background: selected ? 'rgba(18,101,74,0.07)' : 'var(--bg)',
                        }}>
                        <div style={{ width: 16, height: 16, borderRadius: '50%', border: `2px solid ${selected ? 'var(--accent)' : 'var(--border)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          {selected && <div style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--accent)' }} />}
                        </div>
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 700, color: selected ? 'var(--accent)' : 'var(--text)' }}>{label}</div>
                          <div style={{ fontSize: 10, color: 'var(--text3)' }}>{sub}</div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {(a?.type === 'parking' || a?.type === 'ads') && formData.paymentFrequency !== 'Zahrnuto v nájemném' && (
            <div style={{ padding: '12px 14px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', letterSpacing: '0.5px', marginBottom: 10 }}>DPH</div>
              <div style={{ display: 'flex', gap: 6 }}>
                {[
                  { val: 0, label: 'Dle subjektu', icon: '🔄' },
                  { val: 2, label: 'S DPH (21 %)', icon: '📋' },
                  { val: 1, label: 'Bez DPH', icon: '🚫' },
                ].map(({ val, label, icon }) => {
                  const sel = (formData.vatExempt || 0) === val
                  return (
                    <button key={val} type="button" onClick={() => setFormData({...formData, vatExempt: val})}
                      style={{ flex: 1, padding: '8px 6px', borderRadius: 9, cursor: 'pointer', fontSize: 11, fontWeight: 700,
                        border: sel ? '2px solid var(--accent)' : '2px solid var(--border)',
                        background: sel ? 'rgba(18,101,74,0.08)' : 'var(--bg)',
                        color: sel ? 'var(--accent)' : 'var(--text2)',
                      }}>
                      <div>{icon}</div>
                      <div style={{ marginTop: 3 }}>{label}</div>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {formData.paymentFrequency !== 'Zahrnuto v nájemném' && (
            <div>
              {(() => {
                const freqLabelMap = { 'Čtvrtletně': 'Čtvrtletní', 'Pololetně': 'Pololetní', 'Ročně': 'Roční' }
                const base = freqLabelMap[formData.paymentFrequency] || 'Měsíční'
                const withDph = (a?.type === 'commercial' || a?.type === 'ads' || a?.type === 'parking' || a?.type === 'land' || a?.type === 'vehicle' || a?.type === 'service') && isDphSubject
                return (
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>
                    {withDph ? `${base} nájemné bez DPH (Kč)` : `${base} nájemné (Kč)`}
                  </label>
                )
              })()}
              <input type="number" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.rent} onChange={e => setFormData({...formData, rent: e.target.value})} required />
              {(a?.type === 'commercial' || a?.type === 'ads' || a?.type === 'parking' || a?.type === 'land' || a?.type === 'vehicle' || a?.type === 'service') && isDphSubject && Number(formData.rent) > 0 && (
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                  s DPH: <span style={{ fontWeight: 700, color: 'var(--accent)' }}>{(Number(formData.rent) * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                </div>
              )}
              {['Čtvrtletně','Pololetně','Ročně'].includes(formData.paymentFrequency) && Number(formData.rent) > 0 && (() => {
                const pLen = { 'Čtvrtletně': 3, 'Pololetně': 6, 'Ročně': 12 }[formData.paymentFrequency]
                return <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>= <span style={{ fontWeight: 700, color: 'var(--accent)' }}>{(Number(formData.rent) / pLen).toLocaleString('cs-CZ', { maximumFractionDigits: 0 })} Kč / měsíc</span></div>
              })()}
            </div>
            )}
            {(a?.type === 'residential' || a?.type === 'commercial') && (
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>
                  {a?.type === 'commercial' && isDphSubject ? 'Zálohy energie/služby bez DPH (Kč)' : 'Zálohy energií a služeb (Kč)'}
                </label>
                <input type="number" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.deposit} onChange={e => setFormData({...formData, deposit: e.target.value})} />
                {a?.type === 'commercial' && isDphSubject && Number(formData.deposit) > 0 && (
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                    s DPH (21 %): <span style={{ fontWeight: 700, color: 'var(--accent)' }}>{(Number(formData.deposit) * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                  </div>
                )}
              </div>
            )}
          </div>
          {a?.type === 'commercial' && isDphSubject && (
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Zálohy energií a služeb — voda a srážkovné bez DPH (Kč) — DPH 12 %</label>
              <input type="number" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.depositWater} onChange={e => setFormData({...formData, depositWater: e.target.value})} />
              {Number(formData.depositWater) > 0 && (
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                  s DPH (12 %): <span style={{ fontWeight: 700, color: 'var(--accent)' }}>{(Number(formData.depositWater) * 1.12).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                </div>
              )}
            </div>
          )}
          {a?.type === 'commercial' && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 4 }}>
                <input type="checkbox" checked={!!formData.flatFeeEnabled}
                  onChange={e => setFormData({...formData, flatFeeEnabled: e.target.checked})}
                  style={{ width: 15, height: 15, cursor: 'pointer', accentColor: 'var(--accent)' }} />
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>Paušální poplatek energií a služeb</span>
              </label>
              <div style={{ fontSize: 11, color: 'var(--text3)', paddingLeft: 23, marginBottom: formData.flatFeeEnabled ? 8 : 0 }}>Místo záloh — paušál se počítá jako součást nájmu (DPH 21 %).</div>
              {formData.flatFeeEnabled && (
                <>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>{isDphSubject ? 'Paušál bez DPH (Kč)' : 'Paušální poplatek (Kč)'}</label>
                  <input type="number" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.flatFee} onChange={e => setFormData({...formData, flatFee: e.target.value})} />
                  {isDphSubject && Number(formData.flatFee) > 0 && (
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                      s DPH (21 %): <span style={{ fontWeight: 700, color: 'var(--accent)' }}>{(Number(formData.flatFee) * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          {(a?.type === 'ads' || a?.type === 'parking' || a?.type === 'land' || a?.type === 'vehicle' || a?.type === 'service' || a?.type === 'ostatni') && (
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Frekvence plateb</label>
              <select className="btn" style={{ width: '100%', cursor: 'pointer' }}
                value={formData.paymentFrequency || 'Měsíčně'}
                onChange={e => setFormData({...formData, paymentFrequency: e.target.value, calendarYearBilling: false})}>
                {['Měsíčně', 'Čtvrtletně', 'Pololetně', 'Ročně'].map(f => <option key={f}>{f}</option>)}
                {a?.type === 'parking' && <option value="Zahrnuto v nájemném">Zahrnuto v nájemném</option>}
              </select>
              {formData.paymentFrequency === 'Ročně' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, cursor: 'pointer', userSelect: 'none' }}>
                  <input type="checkbox" checked={!!formData.calendarYearBilling}
                    onChange={e => setFormData({...formData, calendarYearBilling: e.target.checked})}
                    style={{ width: 14, height: 14, accentColor: 'var(--accent)', cursor: 'pointer' }} />
                  <span style={{ fontSize: 12, color: 'var(--text2)' }}>Platby dle kalendářního roku (Jan–Dec)</span>
                </label>
              )}
            </div>
          )}
          {(a?.type === 'ads' || a?.type === 'parking' || a?.type === 'land' || a?.type === 'vehicle' || a?.type === 'service' || a?.type === 'ostatni') && formData.paymentFrequency !== 'Zahrnuto v nájemném' && (
            <div>
              {['Čtvrtletně','Pololetně','Ročně'].includes(formData.paymentFrequency) && (
                <>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Celkové nájemné za dobu smlouvy (Kč)</label>
                  <input type="number" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', marginBottom: 8 }}
                    placeholder="Volitelné — pouze informativní"
                    value={formData.rentTotal || ''} onChange={e => setFormData({...formData, rentTotal: e.target.value})} />
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 8 }}>Informativní pole — nevstupuje do výpočtů plateb.</div>
                </>
              )}
            </div>
          )}
          {a?.type === 'parking' && formData.paymentFrequency === 'Zahrnuto v nájemném' && (
            <div style={{ background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--tone-green-text)' }}>
              🅿️ Parkovací stání je zahrnuto v nájemném — částka se nezadává.
            </div>
          )}
          {(a?.type === 'residential' || a?.type === 'commercial') && (
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Složená kauce (Kč)</label>
              <input type="number" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }} value={formData.cauce} onChange={e => setFormData({...formData, cauce: e.target.value})} />
            </div>
          )}
          {(a?.type === 'residential' || a?.type === 'commercial') && (
            <div style={{ padding: '12px 14px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input type="checkbox" id="dp-incl-park" checked={!!formData.includedParkingEnabled}
                  onChange={e => setFormData({ ...formData, includedParkingEnabled: e.target.checked, includedParkingSpots: e.target.checked ? formData.includedParkingSpots : '', includedParkingRent: e.target.checked ? formData.includedParkingRent : '' })}
                  style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--accent)', flexShrink: 0 }} />
                <label htmlFor="dp-incl-park" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', cursor: 'pointer' }}>
                  Nájemné zahrnuje parkovací stání
                </label>
              </div>
              {formData.includedParkingEnabled && (
                <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Počet parkovacích míst</label>
                      <input type="number" min="1" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }}
                        placeholder="1"
                        value={formData.includedParkingSpots}
                        onChange={e => setFormData({...formData, includedParkingSpots: e.target.value})} />
                    </div>
                    {a?.type === 'residential' && (
                    <div>
                      <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Nájemné za parkování (Kč/měs)</label>
                      <input type="number" min="0" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }}
                        placeholder="0"
                        value={formData.includedParkingRent || ''}
                        onChange={e => setFormData({...formData, includedParkingRent: e.target.value})} />
                    </div>
                    )}
                  </div>
                  {a?.type === 'residential' && ((Number(formData.rent) || 0) + (Number(formData.includedParkingRent) || 0)) > 0 && (
                    <div style={{ background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 8, padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 12, color: 'var(--tone-green-text)', fontWeight: 600 }}>Celkové měsíční nájemné</span>
                      <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--tone-green-text)' }}>
                        {((Number(formData.rent) || 0) + (Number(formData.includedParkingRent) || 0)).toLocaleString('cs-CZ')} Kč
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 8 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Platnost od</label>
              <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.start} onChange={e => setFormData({...formData, start: e.target.value})} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Platnost do{!formData.openEnd && formData.paymentFrequency !== 'Zahrnuto v nájemném' ? ' *' : ''}</label>
              {formData.openEnd ? <div className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'default', fontWeight: 800, background: 'var(--tone-green-soft)', borderColor: 'var(--tone-green-border)', color: 'var(--tone-green-text)' }}>♾ Na dobu neurčitou</div> : (
                <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.end} onChange={e => setFormData({...formData, end: e.target.value})}
                  required={formData.paymentFrequency !== 'Zahrnuto v nájemném'} />
              )}
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--text2)', cursor: 'pointer', marginTop: 6, whiteSpace: 'nowrap' }}>
                <input type="checkbox" checked={!!formData.openEnd} onChange={e => setFormData({ ...formData, openEnd: e.target.checked, end: e.target.checked ? '' : formData.end })} />
                Na dobu neurčitou
              </label>
            </div>
          </div>
          {formData.paymentFrequency !== 'Zahrnuto v nájemném' && (
            <div style={{ marginTop: 8 }}>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>V nájmu od</label>
              <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.tenancySince || ''} onChange={e => setFormData({...formData, tenancySince: e.target.value})} />
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                Od kdy nájem reálně trvá (jen evidence, platby se tím neřídí).{!formData.tenancySince && tenancySince(c, contracts) ? ` Prázdné = ${tenancySince({ ...c, tenancySince: null }, contracts)}.` : ''}
              </div>
            </div>
          )}

          {formData.paymentFrequency === 'Zahrnuto v nájemném' ? (
            <div style={{ background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--tone-green-text)' }}>
              🅿️ Splatnost se řídí nadřazenou smlouvou — parkovací stání je zahrnuto v nájemném.
            </div>
          ) : (
          <div>
            <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Den splatnosti</label>
            <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }}
              value={['15. den v měsíci',DUE_PREPAID,'Dle vystavené faktury','Konkrétní datum','Vlastní'].includes(formData.dueDay) ? formData.dueDay : 'Vlastní'}
              onChange={e => setFormData({...formData, dueDay: e.target.value, dueDayCustom: ''})}>
              <option value="15. den v měsíci">15. den v měsíci</option>
              <option value={DUE_PREPAID}>{DUE_PREPAID}</option>
              <option value="Dle vystavené faktury">Dle vystavené faktury</option>
              <option value="Konkrétní datum">Konkrétní datum (vždy stejný den v roce)…</option>
              <option value="Vlastní">Vlastní text…</option>
            </select>
            {formData.dueDay === 'Vlastní' && (
              <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', marginTop: 8 }}
                placeholder="např. 1. den v měsíci" value={formData.dueDayCustom || ''} onChange={e => setFormData({...formData, dueDayCustom: e.target.value})} />
            )}
            {formData.dueDay === 'Konkrétní datum' && (() => {
              const parseFixed = (val) => {
                if (!val) return ''
                if (val.includes('-')) { const [,m,d] = val.split('-'); return `2000-${m}-${d}` }
                const parts = val.replace(/\.$/, '').split('.')
                if (parts.length >= 2) return `2000-${parts[1].trim().padStart(2,'0')}-${parts[0].trim().padStart(2,'0')}`
                return ''
              }
              return (
                <div style={{ marginTop: 8 }}>
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 4 }}>Vyber den a měsíc (rok se ignoruje — datum platí každý rok):</div>
                  <input type="date" className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                    value={parseFixed(formData.dueDayCustom) || '2000-01-01'}
                    onChange={e => { const [,m,d] = e.target.value.split('-'); setFormData({...formData, dueDayCustom: `${parseInt(d)}. ${parseInt(m)}.`}) }} />
                  {formData.dueDayCustom && <div style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 700, marginTop: 5 }}>Splatnost: vždy do {formData.dueDayCustom} daného roku</div>}
                </div>
              )
            })()}
          </div>
          )}

          {/* Podmínky smlouvy – komerční/reklamy/parking/ostatní */}
          {(a?.type === 'commercial' || a?.type === 'ads' || a?.type === 'parking' || a?.type === 'land' || a?.type === 'vehicle' || a?.type === 'service' || a?.type === 'ostatni') && (
            formData.paymentFrequency === 'Zahrnuto v nájemném' ? (
              <div style={{ background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--tone-green-text)' }}>
                🅿️ Způsob prodloužení smlouvy se řídí nadřazenou smlouvou — parkovací stání je zahrnuto v nájemném.
              </div>
            ) : (
            <div style={{ padding: '14px 16px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', marginBottom: 12, letterSpacing: '0.5px' }}>Podmínky smlouvy</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: a?.type === 'commercial' ? 12 : 0 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Výpovědní lhůta</label>
                  <select className="btn" style={{ width: '100%', cursor: 'pointer' }} value={formData.terminationMonths || ''} onChange={e => setFormData({...formData, terminationMonths: e.target.value})}>
                    <option value="">— Nevyplněno —</option>
                    {[1,2,3,4,5,6,9,12].map(m => <option key={m} value={m}>{m} {m===1?'měsíc':m<5?'měsíce':'měsíců'} před koncem</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Způsob prodloužení</label>
                  <select className="btn" style={{ width: '100%', cursor: 'pointer' }} value={formData.renewalMethod || 'Formou dodatku'} onChange={e => { const v = e.target.value; setFormData({...formData, renewalMethod: v, autoRenewalType: v !== 'Automatické prodloužení' ? '' : formData.autoRenewalType}); }}>
                    <option value="Formou dodatku">Formou dodatku</option>
                    <option value="Formou nové smlouvy">Formou nové smlouvy</option>
                    {a?.type === 'commercial' && <option value="Automatické prodloužení">Automatické prodloužení</option>}
                  </select>
                </div>
              </div>
              {a?.type === 'commercial' && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: formData.valorizationEnabled ? 10 : 0 }}>
                    <input type="checkbox" id="edit-val-com" checked={!!formData.valorizationEnabled} onChange={e => setFormData({...formData, valorizationEnabled: e.target.checked})} style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--accent)' }} />
                    <label htmlFor="edit-val-com" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', cursor: 'pointer' }}>Valorizace nájemného lze uplatňovat</label>
                  </div>
                  {formData.valorizationEnabled && (
                    <div>
                      <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Datum poslední valorizace</label>
                      <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.valorizationDate || ''} onChange={e => setFormData({...formData, valorizationDate: e.target.value})} />
                      {formData.valorizationDate && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Naposledy: {formData.valorizationDate.split('-').reverse().join('. ')}</div>}
                    </div>
                  )}
                </>
              )}
            </div>
            )
          )}

          {/* Automatické prodloužení – jen komerční */}
          {a?.type === 'commercial' && formData.paymentFrequency !== 'Zahrnuto v nájemném' && formData.renewalMethod === 'Automatické prodloužení' && (
            <div style={{ padding: '12px 14px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', letterSpacing: '0.5px', marginBottom: 10 }}>Automatické prodloužení</label>
              <select className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                value={formData.autoRenewalType || ''}
                onChange={e => setFormData({...formData, autoRenewalType: e.target.value})}>
                <option value="">— Bez automatického prodloužení —</option>
                <option value="repeat_2y">Automatické a opakované prodloužení o 2 roky</option>
                <option value="repeat_5y">Automatické a opakované prodloužení o 5 let</option>
                <option value="once_2y">Automatické (neopakované) prodloužení o 2 roky</option>
              </select>
              {formData.autoRenewalType && (
                <div style={{ marginTop: 8, background: 'var(--tone-amber-soft)', border: '1px solid var(--tone-amber-border)', borderRadius: 8, padding: '8px 12px', fontSize: 11, color: 'var(--tone-amber-text)' }}>
                  ⚠️ Smlouva se automaticky prodlouží pokud nebude ukončena {formData.terminationMonths || 6} měsíců před koncem platnosti.
                </div>
              )}
            </div>
          )}

          {/* Podmínky smlouvy – bytové */}
          {a?.type === 'residential' && (
            <div style={{ padding: '14px 16px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', marginBottom: 12, letterSpacing: '0.5px' }}>Podmínky smlouvy</div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Způsob prodloužení</label>
                <select className="btn" style={{ width: '100%', cursor: 'pointer' }} value={formData.renewalMethod || 'Formou dodatku'} onChange={e => setFormData({...formData, renewalMethod: e.target.value})}>
                  <option value="Formou dodatku">Formou dodatku</option>
                  <option value="Formou nové smlouvy">Formou nové smlouvy</option>
                </select>
              </div>
            </div>
          )}

          {/* Osoby sdílející byt – jen bytové */}
          {a?.type === 'residential' && (
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Osoby sdílející byt dle Nájemní smlouvy</label>
              <textarea className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', height: 90, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.6, fontSize: 13 }}
                placeholder={"Jméno a příjmení, datum narození…\n(každá osoba na nový řádek)"}
                value={formData.coResidents || ''} onChange={e => setFormData({...formData, coResidents: e.target.value})} />
            </div>
          )}

          {/* Datum předání – residential + commercial */}
          {(a?.type === 'residential' || a?.type === 'commercial') && (
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Datum předání předmětu nájmu Nájemci</label>
              <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }}
                value={formData.handoverDate || ''} onChange={e => setFormData({...formData, handoverDate: e.target.value})} />
            </div>
          )}

          {/* Vyúčtování energií – residential + commercial */}
          {(a?.type === 'residential' || a?.type === 'commercial') && (
            <div style={{ padding: '14px 16px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', marginBottom: 12, letterSpacing: '0.5px' }}>⚡ Vyúčtování energií a služeb</div>
              {(formData.energySettlements || []).map((s, i) => (
                <div key={i} style={{ display: 'grid', gridTemplateColumns: '110px 1fr auto', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                  <select className="btn" style={{ cursor: 'pointer', padding: '6px 8px' }}
                    value={s.year}
                    onChange={e => {
                      const updated = [...(formData.energySettlements || [])]
                      updated[i] = { ...updated[i], year: parseInt(e.target.value) }
                      setFormData({...formData, energySettlements: updated})
                    }}>
                    {Array.from({length: 14}, (_, k) => 2022 + k).map(y => <option key={y} value={y}>{y}</option>)}
                  </select>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <select className="btn" style={{ cursor: 'pointer', padding: '6px 8px', width: 110 }}
                      value={Number(s.amount) >= 0 ? 'doplatek' : 'preplatek'}
                      onChange={e => {
                        const updated = [...(formData.energySettlements || [])]
                        const abs = Math.abs(Number(updated[i].amount) || 0)
                        updated[i] = { ...updated[i], amount: e.target.value === 'doplatek' ? abs : -abs }
                        setFormData({...formData, energySettlements: updated})
                      }}>
                      <option value="doplatek">Doplatek</option>
                      <option value="preplatek">Přeplatek</option>
                    </select>
                    <input type="number" className="btn" style={{ flex: 1, cursor: 'text', textAlign: 'left' }}
                      placeholder="Kč" min="0"
                      value={Math.abs(Number(s.amount) || 0) || ''}
                      onChange={e => {
                        const updated = [...(formData.energySettlements || [])]
                        const sign = Number(updated[i].amount) < 0 ? -1 : 1
                        updated[i] = { ...updated[i], amount: sign * (Number(e.target.value) || 0) }
                        setFormData({...formData, energySettlements: updated})
                      }} />
                  </div>
                  <button type="button" className="btn" style={{ color: '#dc2626', padding: '4px 10px' }}
                    onClick={() => {
                      const updated = (formData.energySettlements || []).filter((_, j) => j !== i)
                      setFormData({...formData, energySettlements: updated})
                    }}>✕</button>
                </div>
              ))}
              <button type="button" className="btn" style={{ fontSize: 12, marginTop: 4 }}
                onClick={() => {
                  const usedYears = (formData.energySettlements || []).map(s => s.year)
                  const nextYear = Array.from({length: 14}, (_, k) => 2022 + k).find(y => !usedYears.includes(y)) || 2022
                  setFormData({...formData, energySettlements: [...(formData.energySettlements || []), { year: nextYear, amount: 0 }]})
                }}>+ Přidat rok</button>
            </div>
          )}

          {/* Skupina smluv – parking, ads, commercial */}
          {(a?.type === 'parking' || a?.type === 'ads' || a?.type === 'commercial') && (
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Skupina smluv</label>
              <input type="text" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }}
                placeholder={a?.type === 'commercial' ? 'např. Loxone – kanceláře 2024' : a?.type === 'ads' ? 'např. Billboard – Hyundai 2024' : 'např. Loxone – parkování 2024'}
                value={formData.groupLabel || ''}
                onChange={e => setFormData({...formData, groupLabel: e.target.value})} />
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Stejný název = souhrnná platba v sekci Platby</div>
            </div>
          )}

          {/* Verze smlouvy + obsazenost — jen pro bytové jednotky */}
          {a?.type === 'residential' && (
            <div style={{ padding: '14px 16px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text3)', marginBottom: 12, letterSpacing: '0.5px' }}>Typ smlouvy a obsazenost</div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Verze smlouvy</label>
                <select className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }}
                  value={formData.contractVersion || ''}
                  onChange={e => setFormData({...formData, contractVersion: e.target.value})}>
                  <option value="">— Nevyplněno —</option>
                  <option value="Nová verze smlouvy">🆕 Nová verze smlouvy</option>
                  <option value="Stará verze smlouvy">📜 Stará verze smlouvy</option>
                </select>
              </div>
              <div style={{ marginBottom: 12 }}>
                {/* Byty: stejné pole jako „Datum poslední valorizace“ (valorizationDate), bez zaškrtávátka */}
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Poslední navýšení nájemného</label>
                <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} value={formData.valorizationDate || ''} onChange={e => setFormData({...formData, valorizationDate: e.target.value})} />
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Nevyplněné = rok od začátku smlouvy (navýšení dodatkem se pozná samo).</div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Počet osob v bytě</label>
                  <input type="number" min="0" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }}
                    value={formData.occupants || ''} onChange={e => setFormData({...formData, occupants: e.target.value})} placeholder="0" />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Z toho s trvalým bydlištěm</label>
                  <input type="number" min="0" className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left' }}
                    value={formData.permanentResidents || ''} onChange={e => setFormData({...formData, permanentResidents: e.target.value})} placeholder="0" />
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Spolubydlící (jména)</label>
                <textarea className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', height: 60, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5, fontSize: 13 }}
                  placeholder="Jména dalších osob v bytě…"
                  value={formData.coResidents || ''} onChange={e => setFormData({...formData, coResidents: e.target.value})} />
              </div>
            </div>
          )}

          {/* Poznámky ke smlouvě – všechny typy */}
          <div>
            <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 4 }}>Poznámky ke smlouvě</label>
            <textarea className="btn" style={{ width: '100%', cursor: 'text', textAlign: 'left', height: 80, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.6, fontSize: 13 }}
              placeholder="Interní poznámky, specifické podmínky…"
              value={formData.contractNotes || ''} onChange={e => setFormData({...formData, contractNotes: e.target.value})} />
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setIsEditing(false)}>Zrušit</button>
            <button type="submit" className="btn btn-primary">Uložit změny</button>
          </div>
        </form>
      )
    }

    return (
      <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* ── Pás firmy (pronajímatele) + klíčové údaje + záložky ── */}
        {(() => {
          const cSubj = contractSubject(c, assets)
          const cFirm = getFirm ? getFirm(cSubj) : null
          const fc = cFirm ? firmColors(cFirm.color, theme) : { mid: '#12654A', bg: 'var(--bg2)', txt: 'var(--text)', sub: 'var(--text3)' }
          const ev = effectiveToday(c)
          const isIncluded = c.paymentFrequency === 'Zahrnuto v nájemném'
          const freqLabel = { 'Čtvrtletně': 'Nájem / čtvrtletí', 'Pololetně': 'Nájem / pololetí', 'Ročně': 'Nájem / rok' }[c.paymentFrequency] || 'Nájem / měsíc'
          // Stav platby za aktuální měsíc (u víceměsíčních smluv celé platební období)
          const now = new Date()
          const nowSt = c.groupLabel
            ? groupMonthStatus(c.groupLabel, now.getFullYear(), now.getMonth(), { payments, contracts, assets }).status
            : contractMonthStatus(c, now.getFullYear(), now.getMonth(), { payments, contracts, assets }).status
          const paidNow = nowSt === 'paid'
          const tabs = [
            { id: 'overview', label: 'Přehled' },
            { id: 'payments', label: 'Platby' },
            ...((a?.type === 'residential' || a?.type === 'commercial') ? [{ id: 'amendments', label: 'Dodatky' }] : []),
            { id: 'docs', label: 'Dokumenty' },
            { id: 'history', label: 'Historie' },
          ]
          const kv = (label, value, color, onClick) => (
            <div onClick={onClick} style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '8px 12px', cursor: onClick ? 'pointer' : 'default', minWidth: 0 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 3 }}>{label}</div>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: color || 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{value}</div>
            </div>
          )
          return (
            <>
              <div style={{ background: fc.mid, borderRadius: 14, padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ width: 40, height: 40, borderRadius: 11, background: 'rgba(255,255,255,0.2)', color: '#fff', fontSize: 12, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{cFirm ? cFirm.short : '—'}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'rgba(255,255,255,0.85)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{cSubj || '—'}</div>
                  <div style={{ fontSize: 20, fontWeight: 800, color: '#fff', lineHeight: 1.25, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a ? a.unit : 'Neznámý předmět'}</div>
                </div>
                {(() => { const st = contractStatus(c); return <StatusPill kind={st.kind} text={st.text} style={{ boxShadow: '0 0 0 2px rgba(255,255,255,0.35)' }} /> })()}
                {(() => {
                  // Nahraný dokument typu „Smlouva“ (nejnovější) – otevře se jedním klikem
                  const mainDoc = documents
                    .filter(d => d.contractLinkId === c.id && d.relatedType === 'file' && d.relatedId && d.type === 'Smlouva')
                    .sort((x, y) => (parseDate(y.uploadedAt)?.getTime() || 0) - (parseDate(x.uploadedAt)?.getTime() || 0))[0]
                  return mainDoc && (
                    <button onClick={() => openDocFile(mainDoc)} title={`Otevřít: ${mainDoc.name}`}
                      style={{ background: 'rgba(255,255,255,0.2)', color: '#fff', border: '1px solid rgba(255,255,255,0.4)', borderRadius: 8, padding: '6px 12px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', flexShrink: 0 }}>📄 Smlouva</button>
                  )
                })()}
                {!isReadOnly && (
                  <button onClick={handleEditClick} style={{ background: '#fff', color: fc.mid, border: 'none', borderRadius: 8, padding: '6px 12px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', flexShrink: 0 }}>Upravit</button>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
                {kv('Nájemce', t ? t.name : '—', null, t ? () => onOpen('tenant', t.id) : undefined)}
                {kv(freqLabel, isIncluded ? 'zahrnuto' : `${(ev.rent + ev.parking + ev.flatFee).toLocaleString('cs-CZ')} Kč`)}
                {kv('Platnost', c.end ? `do ${c.end}` : 'na dobu neurčitou')}
                {kv('Tento měsíc', isIncluded ? '—' : paidNow ? '✓ Uhrazeno' : nowSt === 'partial' ? '◐ Částečně' : '✕ Neuhrazeno', isIncluded ? null : paidNow ? '#16A34A' : nowSt === 'partial' ? '#D97706' : '#DC2626')}
              </div>

              {/* Záložky – kontrastní: neaktivní tmavý text na světlém, aktivní bílý text na barvě firmy */}
              <div className="rf-tabs-head" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingBottom: 2, borderBottom: '1px solid var(--border)' }}>
                {tabs.map(tb => {
                  const on = contractTab === tb.id
                  return (
                    <button key={tb.id} onClick={() => setContractTab(tb.id)} style={{
                      padding: '8px 18px', borderRadius: '10px 10px 0 0', fontSize: 13.5, fontWeight: 800, cursor: 'pointer',
                      background: on ? fc.mid : 'var(--bg2)', color: on ? '#fff' : 'var(--text)',
                      border: `1px solid ${on ? fc.mid : 'var(--border)'}`, borderBottom: 'none', marginBottom: -3,
                    }}>{tb.label}</button>
                  )
                })}
              </div>
            </>
          )
        })()}

        {contractTab === 'overview' && (<>
        {/* Nájemce + Předmět – 2 karty */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div onClick={() => onOpen('tenant', t?.id)} style={{ cursor: 'pointer', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 14px', transition: 'border-color 0.15s' }}
            onMouseOver={e => e.currentTarget.style.borderColor='var(--accent)'}
            onMouseOut={e => e.currentTarget.style.borderColor='var(--border)'}>
            <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 5 }}>Nájemce</div>
            <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text)', lineHeight: 1.3, marginBottom: 4 }}>{t ? t.name : '—'}</div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent)' }}>Otevřít detail ›</div>
          </div>
          <div onClick={() => onOpen('asset', a?.id)} style={{ cursor: 'pointer', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 14px', transition: 'border-color 0.15s' }}
            onMouseOver={e => e.currentTarget.style.borderColor='var(--accent)'}
            onMouseOut={e => e.currentTarget.style.borderColor='var(--border)'}>
            <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 5 }}>Předmět nájmu</div>
            <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text)', lineHeight: 1.3, marginBottom: 4 }}>{a ? a.unit : '—'}</div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent)' }}>Otevřít detail ›</div>
          </div>
        </div>

        {/* Pronajímatel – jen když je přepsán (ne pro vlastní neplatčcovy ads/parking assety) */}
        {c.billingSubject && !((a?.type === 'ads' || a?.type === 'parking') && !(adsBillingOptions[0]?.label ? firmOf(a?.subject) === firmOf(adsBillingOptions[0].label) : false)) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', background: 'var(--tone-amber-soft)', border: '1px solid var(--tone-amber-border)', borderRadius: 10 }}>
            <span style={{ fontSize: 13 }}>🏢</span>
            <div>
              <div style={{ fontSize: 10, color: 'var(--tone-amber-text)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>Pronajímatel</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--tone-amber-text)' }}>
                {c.billingSubject}
                <span style={{ fontWeight: 400, fontSize: 11 }}>
                  {' · '}{(billingGroups.find(g => firmOf(c.billingSubject) === g.val)?.isVatPayer ? 'Plátce DPH (21 %)' : 'Neplátce DPH')}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Skupina smluv – badge */}
        {c.groupLabel && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', background: '#F5F3FF', border: '1px solid #DDD6FE', borderRadius: 10 }}>
            <span style={{ fontSize: 15 }}>🔗</span>
            <div>
              <div style={{ fontSize: 10, color: 'var(--tone-violet-text)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>Skupina smluv</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--tone-violet-text)' }}>{c.groupLabel}</div>
            </div>
          </div>
        )}

        {/* Zahrnuto parkovací stání – badge */}
        {c.includedParkingSpots > 0 && a?.type === 'residential' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', background: 'var(--tone-blue-soft)', border: '1px solid var(--tone-blue-border)', borderRadius: 10 }}>
            <span style={{ fontSize: 15 }}>🅿️</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 10, color: 'var(--tone-blue-text)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>Nájemné zahrnuje parkovací stání</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--tone-blue-text)' }}>
                {c.includedParkingSpots} {c.includedParkingSpots === 1 ? 'místo' : c.includedParkingSpots < 5 ? 'místa' : 'míst'}
                {c.parking > 0 && <span style={{ fontWeight: 400, fontSize: 11, marginLeft: 8 }}>· {c.parking.toLocaleString('cs-CZ')} Kč/měs</span>}
              </div>
            </div>
          </div>
        )}

        {/* Platnost + splatnost – pill karty nebo hláška */}
        {c.paymentFrequency === 'Zahrnuto v nájemném' ? (
          <div style={{ background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: 'var(--tone-green-text)' }}>
            🅿️ Platnost se řídí příslušnou nájemní smlouvou — parkovací stání je zahrnuto v nájemném.
          </div>
        ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
          {[
            ...(!CONTRACT_ONLY_TYPES.includes(a?.type) && tenancySince(c, contracts) ? [{ label: 'V nájmu od', value: tenancySince(c, contracts), icon: '🕰', edit: 'tenancySince' }] : []),
            ...(() => { const term = currentTerm(c); return term
              ? [{ label: 'Platnost aktuální smlouvy od', value: term.from, icon: '▶', sub: `prodlouženo dodatkem · původně od ${c.start || '—'}` }]
              : [{ label: 'Platnost od', value: c.start || '—', icon: '▶' }] })(),
            { label: 'Platnost do', value: c.end || '♾ Na dobu neurčitou', icon: '⏹', edit: 'end' },
            ...(c.dueDay && c.paymentFrequency !== 'Zahrnuto v nájemném' ? [{ label: 'Splatnost', value: c.dueDay, icon: '📅', edit: 'dueDay' }] : []),
            // Poslední navýšení / valorizace (byty, komerční) – rychlá úprava místo celého formuláře
            ...((a?.type === 'residential' || a?.type === 'commercial') && c.paymentFrequency !== 'Zahrnuto v nájemném'
              ? [{ label: a?.type === 'residential' ? 'Poslední navýšení nájmu' : 'Poslední valorizace', value: c.valorizationDate || '—', icon: '📈', edit: 'valorizationDate' }] : []),
          ].map(({ label, value, icon, sub, edit }) => (
            <div key={label} className="qe-card" style={{ position: 'relative', background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 10, padding: '10px 14px' }}>
              {edit && !isReadOnly && (
                <button className="qe-btn" title={`Upravit: ${label}`} onClick={() => setQuickEdit(edit)}>✏️</button>
              )}
              <div style={{ fontSize: 10, color: 'var(--tone-green-text)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 5 }}>{label}</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>{value}</div>
              {sub && <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 3 }}>{sub}</div>}
            </div>
          ))}
        </div>
        )}

        {quickEdit && (
          <QuickEditDialog field={quickEdit} contract={c} assetType={a?.type} onClose={() => setQuickEdit(null)}
            onSave={(updates) => updateContract(c.id, { ...c, ...updates })} />
        )}

        {/* Dluh – po splatnosti této smlouvy (u skupiny celé skupiny), stejný výpočet jako Platby → Po splatnosti */}
        {(() => {
          if (c.paymentFrequency === 'Zahrnuto v nájemném') return null
          const debt = contractDebt(c, { payments, contracts, assets })
          if (!debt) return null
          const n = debt.items.length, days = debt.maxDays
          const count = (PERIOD_LEN[c.paymentFrequency] || 1) > 1
            ? `${n} ${n === 1 ? 'platba' : n < 5 ? 'platby' : 'plateb'}`
            : `${n} ${n === 1 ? 'měsíc' : n < 5 ? 'měsíce' : 'měsíců'}`
          const MONTHS_LOC = ['lednu','únoru','březnu','dubnu','květnu','červnu','červenci','srpnu','září','říjnu','listopadu','prosinci']
          const note = findDebtNote(debtNotes, c.tenantId, firmOf(contractSubject(c, assets)))
          return (
            <div onClick={() => setContractTab('payments')} title="Otevřít platby"
              style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', background: 'var(--tone-red-soft)', border: '1px solid var(--tone-red-border)', borderRadius: 10, cursor: 'pointer' }}>
              <span style={{ fontSize: 18 }}>❗</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 10, color: 'var(--tone-red-text)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
                  Po splatnosti · {count}{c.groupLabel ? ` · skupina „${c.groupLabel}“` : ''}
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--tone-red-text)' }}>
                  {fmtKc(debt.owe)} · {days} {days === 1 ? 'den' : days < 5 ? 'dny' : 'dní'} po splatnosti · {debt.lastPaid ? `naposledy uhrazeno v ${MONTHS_LOC[debt.lastPaid.m]} ${debt.lastPaid.y}` : 'zatím nic neuhrazeno'}
                </div>
                {note && <DebtNoteLine note={note} style={{ marginTop: 3 }} />}
              </div>
              <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--tone-red-text)', whiteSpace: 'nowrap' }}>Platby ›</span>
            </div>
          )
        })()}

        {/* Blokace navýšení nájmu – rok od začátku smlouvy / od poslední valorizace */}
        {(() => {
          if (a?.type !== 'residential' && a?.type !== 'commercial') return null
          if (c.paymentFrequency === 'Zahrnuto v nájemném' || !isContractOccupying(c)) return null
          const lock = rentIncreaseLock(c)
          if (!lock) return null
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', background: 'var(--tone-amber-soft)', border: '1px solid var(--tone-amber-border)', borderRadius: 10 }}>
              <span style={{ fontSize: 18 }}>❗</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 10, color: 'var(--tone-amber-text)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
                  Nájem zatím nelze navyšovat
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--tone-amber-text)' }}>
                  {lock.reason === 'valorization'
                    ? (a?.type === 'residential' ? `Od posledního navýšení nájemného (${lock.since}) ještě neuplynul rok.` : `Od poslední valorizace (${lock.since}) ještě neuplynul rok.`)
                    : 'Od začátku smlouvy ještě neuplynul rok.'} Navýšení je možné od {lock.until}.
                </div>
              </div>
            </div>
          )
        })()}

        {/* Ohlášená změna – nejbližší dodatek s budoucí účinností (v rámci platnosti smlouvy) */}
        {(() => {
          const today0 = new Date(); today0.setHours(0, 0, 0, 0)
          const endD = parseDate(c.end)
          const future = (c.amendments || []).map(am => ({ am, d: parseDate(am.effectiveFrom) }))
            .filter(x => x.d && x.d > today0 && (!endD || x.d <= endD)).sort((x, y) => x.d - y.d)
          if (!future.length) return null
          const { am, d } = future[0]
          const before = effectiveToday(c), after = getEffectiveValuesAt(c, d)
          const kcF = (v) => `${Math.round(v).toLocaleString('cs-CZ')} Kč`
          const delta = (x, y) => `${y > x ? '+' : '−'}${kcF(Math.abs(y - x))}`
          const per = (PERIOD_LEN[c.paymentFrequency] || 1) > 1 ? ` / ${(c.paymentFrequency || '').toLowerCase()}` : ''
          const rentB = before.rent + before.parking + before.flatFee, rentA = after.rent + after.parking + after.flatFee
          const depB = before.deposit + before.depositWater, depA = after.deposit + after.depositWater
          const parts = []
          if (Math.abs(rentA - rentB) >= 0.5) parts.push(`nájem ${kcF(rentA)}${per} (${delta(rentB, rentA)})`)
          if (Math.abs(depA - depB) >= 0.5) parts.push(`zálohy ${kcF(depA)} (${delta(depB, depA)})`)
          const days = Math.round((d - today0) / 86400000)
          return (
            <div onClick={() => setContractTab('amendments')} title="Otevřít dodatky"
              style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', background: 'var(--tone-blue-soft)', border: '1px solid var(--tone-blue-border)', borderRadius: 10, cursor: 'pointer' }}>
              <span style={{ fontSize: 18 }}>📣</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 10, color: 'var(--tone-blue-text)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
                  Ohlášená změna · za {days} {days === 1 ? 'den' : days < 5 ? 'dny' : 'dní'}{future.length > 1 ? ` · +${future.length - 1} další` : ''}
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--tone-blue-text)' }}>
                  Od {am.effectiveFrom}: {parts.length ? parts.join(' · ') : 'dodatek beze změny částek'}
                </div>
                {am.note && <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 2 }}>{am.note}</div>}
              </div>
              <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--tone-blue-text)', whiteSpace: 'nowrap' }}>Dodatky ›</span>
            </div>
          )
        })()}

        {/* Časová osa smlouvy a rozpad předpisu (ContractInsights.jsx) */}
        <ContractTimeline c={c} contracts={contracts} assetType={a?.type} />
        <ContractRentBreakdown c={c} contracts={contracts} assets={assets} billingGroups={billingGroups} />

        {/* Finanční sekce */}
        {(() => {
          const _eff = effectiveToday(c)
          const effRent = _eff.rent
          const effParking = _eff.parking
          const effDeposit = _eff.deposit
          const effDepWater = _eff.depositWater
          const effFlatFee = _eff.flatFee
          return (
        <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
          <SectionHeader icon="💰" tone="green" title="Finanční přehled" />
          <div style={{ padding: '4px 0' }}>
            {/* Frekvence plateb */}
            {c.paymentFrequency && c.paymentFrequency !== 'Měsíčně' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>Frekvence plateb</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>{c.paymentFrequency}</span>
              </div>
            )}

            {/* Nájemné */}
            {c.paymentFrequency === 'Zahrnuto v nájemném' ? (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>🅿️ Nájemné</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--accent)' }}>Zahrnuto v nájemném</span>
              </div>
            ) : (a?.type === 'commercial' || a?.type === 'ads' || a?.type === 'parking' || a?.type === 'land' || a?.type === 'vehicle' || a?.type === 'service' || a?.type === 'ostatni') && isDphSubject ? (
              <div style={{ padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Nájemné bez DPH</span>
                  <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--price-netto)' }}>{effRent.toLocaleString('cs-CZ')} Kč</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>s DPH 21 %</span>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--price-brutto)' }}>{(effRent * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>Nájemné</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--price-netto)' }}>
                  {(a?.type === 'residential' && effParking > 0
                    ? effRent + effParking
                    : effRent
                  ).toLocaleString('cs-CZ')} Kč
                </span>
              </div>
            )}

            {/* Rozpad nájem + parking – hned pod Nájemné */}
            {a?.type === 'residential' && (c.includedParkingSpots > 0 || effParking > 0) && (
              <div style={{ padding: '6px 16px 9px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                  <span style={{ fontSize: 12, color: 'var(--text3)' }}>z toho holé nájemné</span>
                  <span style={{ fontSize: 12, color: 'var(--text2)' }}>{effRent.toLocaleString('cs-CZ')} Kč</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: 'var(--text3)' }}>
                    z toho parkování{c.includedParkingSpots > 0 ? ` (${c.includedParkingSpots} ${c.includedParkingSpots === 1 ? 'místo' : c.includedParkingSpots < 5 ? 'místa' : 'míst'})` : ''}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--text2)' }}>
                    {effParking > 0 ? `${effParking.toLocaleString('cs-CZ')} Kč` : 'zahrnuto v nájemném'}
                  </span>
                </div>
              </div>
            )}

            {/* Zálohy – residential: jeden řádek */}
            {a?.type === 'residential' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>Zálohy energií a služeb</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--price-netto)' }}>{effDeposit.toLocaleString('cs-CZ')} Kč</span>
              </div>
            )}

            {/* Zálohy – commercial s DPH */}
            {a?.type === 'commercial' && isDphSubject && (effDeposit > 0) && (
              <div style={{ padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Zálohy energií a služeb bez DPH</span>
                  <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--price-netto)' }}>{effDeposit.toLocaleString('cs-CZ')} Kč</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>s DPH 21 %</span>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--price-brutto)' }}>{(effDeposit * 1.21).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                </div>
              </div>
            )}
            {a?.type === 'commercial' && !isDphSubject && effDeposit > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>Zálohy energií a služeb</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--price-netto)' }}>{effDeposit.toLocaleString('cs-CZ')} Kč</span>
              </div>
            )}
            {a?.type === 'commercial' && isDphSubject && (effDepWater > 0) && (
              <div style={{ padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Zálohy — voda a srážkovné bez DPH</span>
                  <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--price-netto)' }}>{effDepWater.toLocaleString('cs-CZ')} Kč</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>s DPH 12 %</span>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--price-brutto)' }}>{(effDepWater * 1.12).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč</span>
                </div>
              </div>
            )}

            {/* Složená kauce */}
            {(a?.type === 'residential' || a?.type === 'commercial') && c.cauce > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>Složená kauce</span>
                {(() => {
                  // Stav kauce: drží se / k vrácení / vypořádáno / převedena na navazující smlouvu (CauceUI.cauceInfo)
                  const ci = cauceInfo(c, contracts, cauceSettlements)
                  const st = ci?.settlement
                  const label = !ci ? '' : ci.status === 'held' ? 'drží se' : ci.status === 'toReturn' ? 'k vrácení'
                    : ci.status === 'transferred' ? (st?.transferredTo ? `převedena na ${assets.find(x => x.id === ci.successor?.assetId)?.unit || 'jiný prostor'} (dodatek)` : 'převedena na navazující smlouvu')
                    : `vypořádáno – vráceno ${fmtKc(st.returned)}${st.offsetAmount > 0 ? `, započteno ${fmtKc(st.offsetAmount)}` : ''}`
                  const tone = ci?.status === 'toReturn' ? 'amber' : ci?.status === 'settled' ? 'green' : 'gray'
                  return (
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{c.cauce.toLocaleString('cs-CZ')} Kč</span>
                      {label && <span style={{ fontSize: 11, fontWeight: 800, padding: '1px 8px', borderRadius: 999, background: `var(--tone-${tone}-soft)`, color: `var(--tone-${tone}-text)`, border: `1px solid var(--tone-${tone}-border)` }}>{label}</span>}
                      {!isReadOnly && ci && ci.status !== 'transferred' && (
                        <button className={`btn btn-sm ${ci.status === 'toReturn' ? 'btn-tone-amber' : ''}`} style={{ fontWeight: 700 }} onClick={() => setCauceFor(c)}>{st ? 'Upravit' : 'Vypořádat'}</button>
                      )}
                    </span>
                  )
                })()}
              </div>
            )}

            {/* Parkovné – non-residential */}
            {effParking > 0 && a?.type !== 'residential' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>Parkovné</span>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{effParking.toLocaleString('cs-CZ')} Kč</span>
              </div>
            )}
            {/* Parkovací stání v nájemném – non-residential */}
            {c.includedParkingSpots > 0 && a?.type !== 'residential' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>🅿️ Parkovací stání v nájemném</span>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--accent)' }}>{c.includedParkingSpots} {c.includedParkingSpots === 1 ? 'místo' : c.includedParkingSpots < 5 ? 'místa' : 'míst'}</span>
              </div>
            )}
          </div>
        </div>
          )
        })()}

        {/* Podmínky smlouvy */}
        {(a?.type === 'residential'
          ? (c.renewalMethod)
          : (c.terminationMonths || c.renewalMethod || c.invoiceDue || (a?.type === 'commercial' && c.valorizationEnabled))
        ) && (
          <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <SectionHeader icon="📋" tone="blue" title="Podmínky smlouvy" />
            <div style={{ padding: '4px 0' }}>
              {/* Bytové: text výpovědní doby */}
              {a?.type === 'residential' && (
                <div style={{ padding: '10px 16px', borderBottom: c.renewalMethod ? '1px solid var(--border)' : 'none' }}>
                  <div style={{ fontSize: 12, color: 'var(--tone-green-text)', background: 'var(--tone-green-soft)', border: '1px solid var(--tone-green-border)', borderRadius: 8, padding: '8px 12px' }}>
                    Výpovědní doba činí <strong>3 měsíce</strong> počítající se od 1. dne měsíce následujícího po obdržení výpovědi
                  </div>
                </div>
              )}
              {/* Komerční: výpovědní lhůta + termín */}
              {a?.type !== 'residential' && c.terminationMonths && (() => {
                const termDate = computeTerminationDate(c.end, c.terminationMonths)
                return (<>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                    <span style={{ fontSize: 13, color: 'var(--text2)' }}>Výpovědní lhůta</span>
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{c.terminationMonths} {c.terminationMonths === 1 ? 'měsíc' : c.terminationMonths < 5 ? 'měsíce' : 'měsíců'} před koncem</span>
                  </div>
                  {termDate && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                      <span style={{ fontSize: 13, color: 'var(--text2)' }}>Nejzazší termín výpovědi</span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--tone-amber-text)', background: 'var(--tone-amber-soft)', padding: '2px 10px', borderRadius: 6 }}>{termDate}</span>
                    </div>
                  )}
                </>)
              })()}
              {c.renewalMethod && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Způsob prodloužení</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{c.renewalMethod}</span>
                </div>
              )}
              {c.autoRenewalType && (() => {
                const labels = { repeat_2y: 'Opakované o 2 roky', repeat_5y: 'Opakované o 5 let', once_2y: 'Jednorázové o 2 roky' }
                return (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)', background: 'var(--tone-amber-soft)' }}>
                    <span style={{ fontSize: 13, color: 'var(--tone-amber-text)' }}>🔄 Automatické prodloužení</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--tone-amber-text)', background: 'var(--tone-amber-soft)', border: '1px solid var(--tone-amber-border)', padding: '2px 10px', borderRadius: 20 }}>
                      {labels[c.autoRenewalType] || c.autoRenewalType}
                    </span>
                  </div>
                )
              })()}
              {a?.type === 'commercial' && c.invoiceDue && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Splatnost faktury</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{c.invoiceDue}</span>
                </div>
              )}
              {a?.type === 'commercial' && (
                <div style={{ padding: '9px 16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: 'var(--text2)' }}>Valorizace nájemného</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: c.valorizationEnabled ? 'var(--tone-green-text)' : 'var(--text3)', background: c.valorizationEnabled ? 'var(--tone-green-soft)' : 'var(--bg2)', border: `1px solid ${c.valorizationEnabled ? 'var(--tone-green-border)' : 'var(--border)'}`, padding: '2px 10px', borderRadius: 20 }}>
                      {c.valorizationEnabled ? '✓ Lze uplatňovat' : '✗ Není sjednána'}
                    </span>
                  </div>
                  {c.valorizationEnabled && c.valorizationDate && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                      <span style={{ fontSize: 12, color: 'var(--text3)' }}>Poslední valorizace</span>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{c.valorizationDate}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Verze smlouvy + obsazenost */}
        {(c.contractVersion || c.occupants != null || c.coResidents || (a?.type === 'residential' && c.valorizationDate)) && (
          <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <SectionHeader icon="👥" tone="violet" title="Obsazenost a verze smlouvy" />
            <div style={{ padding: '4px 0' }}>
              {a?.type === 'residential' && c.valorizationDate && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Poslední navýšení nájemného</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{c.valorizationDate}</span>
                </div>
              )}
              {c.contractVersion && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Verze smlouvy</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{c.contractVersion}</span>
                </div>
              )}
              {c.occupants != null && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Počet osob v bytě</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{c.occupants}</span>
                </div>
              )}
              {c.permanentResidents != null && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: c.coResidents ? '1px solid var(--border)' : 'none' }}>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>Z toho s trvalým bydlištěm</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{c.permanentResidents}</span>
                </div>
              )}
              {c.coResidents && (
                <div style={{ padding: '9px 16px' }}>
                  <div style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 6 }}>Osoby sdílející byt dle NS</div>
                  <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{c.coResidents}</div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Datum předání – jen residential + commercial */}
        {(a?.type === 'residential' || a?.type === 'commercial') && c.handoverDate && (
          <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <SectionHeader icon="🔑" tone="amber" title="Předání předmětu nájmu" />
            <div style={{ padding: '4px 0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px' }}>
                <span style={{ fontSize: 13, color: 'var(--text2)' }}>Datum předání předmětu nájmu Nájemci</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>{c.handoverDate}</span>
              </div>
            </div>
          </div>
        )}

        {/* Stavy měřidel – jen residential + commercial */}
        {(a?.type === 'residential' || a?.type === 'commercial') && <MeterReadings contract={c} />}

        {/* Vývoj nájemní smlouvy – dodatky nad skupinou prostorů (v1.6.3) */}
        <GroupAmendmentHistory contract={c} records={amendmentsForContract(c, groupAmendments, contracts)} onOpen={onOpen} onNew={(base) => setAmendFor(base)} />

        {/* Poznámky ke smlouvě – všechny typy: záznamy s datem + 📌 staré pole „Poznámky ke smlouvě“ */}
        <NotesSection entityType="contract" entityId={c.id}
          pinned={c.contractNotes && c.contractNotes.trim() ? { title: 'Poznámka ve smlouvě', text: c.contractNotes, onSave: async (txt) => { await updateContract(c.id, { ...c, contractNotes: txt.trim() || null }); return true } } : null} />

        {/* Vyúčtování energií – jen residential + commercial */}
        {(a?.type === 'residential' || a?.type === 'commercial') && c.energySettlements && c.energySettlements.length > 0 && (
          <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <SectionHeader icon="⚡" tone="amber" title="Vyúčtování energií a služeb za předchozí roky" />
            <div style={{ padding: '4px 0' }}>
              {[...c.energySettlements].sort((a, b) => b.year - a.year).map((s, i, arr) => {
                const isDoplatek = Number(s.amount) > 0
                return (
                  <div key={s.year} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 16px', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none' }}>
                    <span style={{ fontSize: 13, color: 'var(--text2)' }}>Rok {s.year}</span>
                    <span style={{ fontSize: 13, fontWeight: 700, color: isDoplatek ? '#dc2626' : '#16a34a', background: isDoplatek ? 'var(--tone-red-soft)' : '#dcfce7', padding: '2px 10px', borderRadius: 20 }}>
                      {isDoplatek ? '▲' : '▼'} {Math.abs(Number(s.amount)).toLocaleString('cs-CZ')} Kč {isDoplatek ? 'doplatek' : 'přeplatek'}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        </>)}

        {/* ── HISTORIE ZMĚN NÁJEMNÉHO / ZÁLOH (záložka Dodatky) ── */}
        {contractTab === 'amendments' && (a?.type === 'residential' || a?.type === 'commercial') && (
          <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', marginBottom: 0 }}>
            <div className="sec-head">
              <div className="sec-head-icon" style={{ background: 'var(--tone-blue-soft)', borderColor: 'var(--tone-blue-border)' }}>📈</div>
              <div className="sec-head-title">Dodatky – změny nájemného a záloh</div>
              {!isReadOnly && (
                <button className="btn btn-sm" onClick={() => { setAmendForm(v => !v); setAmendData({ id: '', effectiveFrom: '', rent: '', deposit: '', depositWater: '', flatFee: '', parking: '', note: '', termOn: false, termFrom: '', termTo: '' }) }}
                  style={{ fontSize: 11.5, padding: '3px 10px', fontWeight: 700 }}>
                  {amendForm ? '✕ Zrušit' : '+ Přidat změnu'}
                </button>
              )}
            </div>

            {/* Formulář pro nový amendment */}
            {amendForm && !isReadOnly && (() => {
              const isRes = a?.type === 'residential'
              const isComm = a?.type === 'commercial'
              const effNow = effectiveToday(c)
              const isoToCz = (iso) => {
                if (!iso) return ''
                const [yr, mo, day] = iso.split('-')
                return `${parseInt(day)}. ${parseInt(mo)}. ${yr}`
              }
              const handleSaveAmend = async () => {
                const term = amendData.termOn && amendData.termFrom && amendData.termTo
                if (amendData.termOn && !term) { showToast('Vyplňte nové období smlouvy (od i do), nebo zrušte „Prodlužuje smlouvu“.', 'warning'); return }
                if (term && amendData.termTo <= amendData.termFrom) { showToast('Konec nového období musí být po jeho začátku.', 'warning'); return }
                const effIso = amendData.effectiveFrom || (term ? amendData.termFrom : '')
                if (!effIso) return
                const payload = {
                  contractId: c.id,
                  effectiveFrom: isoToCz(effIso),
                  rent: amendData.rent !== '' ? Number(amendData.rent) : null,
                  deposit: amendData.deposit !== '' ? Number(amendData.deposit) : null,
                  depositWater: amendData.depositWater !== '' ? Number(amendData.depositWater) : null,
                  flatFee: amendData.flatFee !== '' ? Number(amendData.flatFee) : null,
                  parking: amendData.parking !== '' ? Number(amendData.parking) : null,
                  note: amendData.note || null,
                  // Prodloužení smlouvy dodatkem: nové období (konec se propíše do smlouvy, začátek smlouvy zůstává kvůli historii)
                  termFrom: term ? isoToCz(amendData.termFrom) : null,
                  termTo: term ? isoToCz(amendData.termTo) : null,
                }
                // Alespoň jedna částka, nebo prodloužení
                const hasValue = [payload.rent, payload.deposit, payload.depositWater, payload.flatFee, payload.parking].some(v => v !== null)
                if (!hasValue && !term) { showToast('Vyplňte novou částku, nebo prodloužení smlouvy.', 'warning'); return }
                if (amendData.id) {
                  const orig = (c.amendments || []).find(x => x.id === amendData.id)
                  await updateAmendment({ ...payload, id: amendData.id, added: orig?.added || null })
                } else await addAmendment(payload)
                setAmendForm(false)
              }
              const inp = (label, field, placeholder) => (
                <div>
                  <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 4 }}>{label}</label>
                  <input type="number" className="btn" placeholder={placeholder}
                    style={{ width: '100%', cursor: 'text', textAlign: 'left', background: 'var(--bg2)', boxSizing: 'border-box' }}
                    value={amendData[field]} onChange={e => setAmendData(p => ({ ...p, [field]: e.target.value }))} />
                </div>
              )
              return (
                <div style={{ padding: '16px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 12 }}>
                    {amendData.id ? '✏️ Úprava dodatku. ' : ''}Nové hodnoty platné od zadaného data. Ponechejte prázdné pole = beze změny.
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 4 }}>Účinnost od *</label>
                      <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left', background: 'var(--bg2)', boxSizing: 'border-box', borderColor: amendData.effectiveFrom ? 'var(--border)' : '#F59E0B' }}
                        value={amendData.effectiveFrom} onChange={e => setAmendData(p => ({ ...p, effectiveFrom: e.target.value }))} />
                    </div>
                    {inp('Nájemné (Kč)', 'rent', `Aktuálně: ${Number(effNow.rent).toLocaleString('cs-CZ')}`)}
                    {isRes && inp('Zálohy energie (Kč)', 'deposit', `Aktuálně: ${Number(effNow.deposit).toLocaleString('cs-CZ')}`)}
                    {isComm && inp('Zálohy (Kč)', 'deposit', `Aktuálně: ${Number(effNow.deposit).toLocaleString('cs-CZ')}`)}
                    {((isComm && isDphSubject) || (isRes && Number(c.depositWater) > 0)) && inp('Zálohy voda (Kč)', 'depositWater', `Aktuálně: ${Number(effNow.depositWater).toLocaleString('cs-CZ')}`)}
                    {isComm && inp('Paušál (Kč)', 'flatFee', `Aktuálně: ${Number(effNow.flatFee).toLocaleString('cs-CZ')}`)}
                    {(isRes || isComm) && inp('Parkování (Kč)', 'parking', `Aktuálně: ${Number(effNow.parking).toLocaleString('cs-CZ')}`)}
                  </div>
                  <div style={{ marginBottom: 12 }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 4 }}>Poznámka (nepovinné)</label>
                    <input type="text" className="btn" placeholder="Např. valorizace dle CPI 2026, dohoda smluvních stran…"
                      style={{ width: '100%', cursor: 'text', textAlign: 'left', background: 'var(--bg2)', boxSizing: 'border-box' }}
                      value={amendData.note} onChange={e => setAmendData(p => ({ ...p, note: e.target.value }))} />
                  </div>
                  {/* Prodloužení smlouvy dodatkem (nepovinné) – nové období; konec se propíše do smlouvy */}
                  <div style={{ marginBottom: 12, padding: amendData.termOn ? '10px 12px' : 0, borderRadius: 10, border: amendData.termOn ? '1px solid var(--tone-green-border)' : 'none', background: amendData.termOn ? 'var(--tone-green-soft)' : 'transparent' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 700, color: amendData.termOn ? 'var(--tone-green-text)' : 'var(--text2)', cursor: 'pointer' }}>
                      <input type="checkbox" checked={!!amendData.termOn} onChange={e => setAmendData(p => ({ ...p, termOn: e.target.checked }))} />
                      Dodatek prodlužuje smlouvu
                    </label>
                    {amendData.termOn && (
                      <>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 8 }}>
                          <div>
                            <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 4 }}>Platnost aktuální smlouvy od *</label>
                            <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left', background: 'var(--bg)', boxSizing: 'border-box' }}
                              value={amendData.termFrom} onChange={e => setAmendData(p => ({ ...p, termFrom: e.target.value }))} />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 4 }}>Platnost do *</label>
                            <input type="date" className="btn" style={{ width: '100%', cursor: 'pointer', textAlign: 'left', background: 'var(--bg)', boxSizing: 'border-box' }}
                              value={amendData.termTo} onChange={e => setAmendData(p => ({ ...p, termTo: e.target.value }))} />
                          </div>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 6, lineHeight: 1.45 }}>Konec smlouvy se nastaví na „Platnost do“. Začátek smlouvy zůstává (historie plateb se nemění) – v detailu se ukáže „Platnost aktuální smlouvy od“.</div>
                      </>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn btn-sm" onClick={() => setAmendForm(false)} style={{ flex: 1 }}>Zrušit</button>
                    <button className="btn btn-sm" onClick={handleSaveAmend}
                      style={{ flex: 2, background: amendData.effectiveFrom || (amendData.termOn && amendData.termFrom) ? '#16A34A' : '#9CA3AF', color: '#fff', border: 'none', fontWeight: 700 }}>
                      ✓ {amendData.id ? 'Uložit úpravu' : 'Uložit změnu'}
                    </button>
                  </div>
                </div>
              )
            })()}

            {/* Seznam existujících amendments */}
            {(c.amendments || []).length === 0 && !amendForm ? (
              <div style={{ padding: 12 }}><EmptyState compact icon="📈" title="Zatím žádné dodatky" text="Změnu nájemného či záloh nebo prodloužení smlouvy přidáte přes + Přidat změnu." /></div>
            ) : (
              <div style={{ padding: '4px 0' }}>
                {[...(c.amendments || [])].reverse().map((am, i, arr) => (
                  <div key={am.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', padding: '10px 16px', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none', gap: 12 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                        <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)' }}>Od {am.effectiveFrom}</span>
                        {am.note && <span style={{ fontSize: 11, color: 'var(--text3)', fontStyle: 'italic' }}>{am.note}</span>}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {am.termFrom && (
                          <span style={{ fontSize: 11, background: 'var(--tone-green-soft)', color: 'var(--tone-green-text)', border: '1px solid var(--tone-green-border)', padding: '1px 8px', borderRadius: 6, fontWeight: 800 }}>
                            🔁 Prodloužení: {am.termFrom} – {am.termTo || 'na dobu neurčitou'}
                          </span>
                        )}
                        {am.rent !== null && am.rent !== undefined && (
                          <span style={{ fontSize: 11, background: 'var(--tone-blue-soft)', color: '#1e40af', padding: '2px 8px', borderRadius: 6, fontWeight: 700 }}>
                            Nájem: {Number(am.rent).toLocaleString('cs-CZ')} Kč
                          </span>
                        )}
                        {am.deposit !== null && am.deposit !== undefined && (
                          <span style={{ fontSize: 11, background: '#D1FAE5', color: '#065f46', padding: '2px 8px', borderRadius: 6, fontWeight: 700 }}>
                            Zálohy: {Number(am.deposit).toLocaleString('cs-CZ')} Kč
                          </span>
                        )}
                        {am.depositWater !== null && am.depositWater !== undefined && (
                          <span style={{ fontSize: 11, background: 'var(--tone-blue-soft)', color: 'var(--tone-blue-text)', padding: '2px 8px', borderRadius: 6, fontWeight: 700 }}>
                            Voda: {Number(am.depositWater).toLocaleString('cs-CZ')} Kč
                          </span>
                        )}
                        {am.flatFee !== null && am.flatFee !== undefined && (
                          <span style={{ fontSize: 11, background: '#FEF9C3', color: '#713f12', padding: '2px 8px', borderRadius: 6, fontWeight: 700 }}>
                            Paušál: {Number(am.flatFee).toLocaleString('cs-CZ')} Kč
                          </span>
                        )}
                        {am.parking !== null && am.parking !== undefined && (
                          <span style={{ fontSize: 11, background: '#F3E8FF', color: '#6b21a8', padding: '2px 8px', borderRadius: 6, fontWeight: 700 }}>
                            Parkování: {Number(am.parking).toLocaleString('cs-CZ')} Kč
                          </span>
                        )}
                      </div>
                    </div>
                    {!isReadOnly && (
                      <button title="Upravit dodatek" onClick={() => {
                        setAmendData({ id: am.id, effectiveFrom: czToIso(am.effectiveFrom), note: am.note || '',
                          rent: am.rent ?? '', deposit: am.deposit ?? '', depositWater: am.depositWater ?? '', flatFee: am.flatFee ?? '', parking: am.parking ?? '',
                          termOn: !!am.termFrom, termFrom: am.termFrom ? czToIso(am.termFrom) : '', termTo: am.termTo ? czToIso(am.termTo) : '' })
                        setAmendForm(true)
                      }} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, padding: '2px 4px', flexShrink: 0 }}>✏️</button>
                    )}
                    {!isReadOnly && (
                      <button onClick={() => setConfirmDialog({
                        title: 'Smazat změnu?',
                        text: `Změna od ${am.effectiveFrom} bude odstraněna. Platby evidované za minulé měsíce zůstanou zachovány.`,
                        danger: true, okLabel: 'Smazat změnu',
                        onOk: () => { deleteAmendment(am.id, c.id) }
                      })} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', fontSize: 16, padding: '2px 4px', flexShrink: 0 }} title="Smazat">✕</button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Záložka Platby */}
        {contractTab === 'payments' && renderPaymentsSection(c)}

        {/* Záložka Dokumenty */}
        {contractTab === 'docs' && renderDocsSection(a?.subject)}

        {/* Záložka Historie – záznamy z historie změn */}
        {contractTab === 'history' && <ContractHistory contract={c} />}

        {/* Akce se smlouvou – na záložce Přehled */}
        {contractTab === 'overview' && !isReadOnly && <div style={{ display: 'flex', gap: 8, marginTop: 24, padding: '16px 0 4px', borderTop: '1px solid var(--border)' }}>
          {c.status === 'active' && (
            <button
              className="btn btn-sm btn-tone-green"
              style={{ flex: 1 }}
              onClick={() => setRenewFor(c)}
            >
              🔁 Navazující smlouva
            </button>
          )}
          {c.status === 'active' && (
            <button
              className="btn btn-sm btn-tone-violet"
              style={{ flex: 1 }}
              title="Přidat / odebrat / vyměnit prostory, změnit nájem, zálohy nebo kauci"
              onClick={() => setAmendFor(c)}
            >
              📑 Dodatek ke smlouvě
            </button>
          )}
          {c.status === 'active' && (
            <button
              className="btn btn-sm btn-tone-blue"
              style={{ flex: 1 }}
              onClick={() => setChangeFor(c)}
            >
              👤 Změna nájemce
            </button>
          )}
          <button
            className="btn btn-sm btn-tone-amber"
            style={{ flex: 1 }}
            onClick={() => {
              // Výchozí poslední den nájmu: dnes, nebo dřívější sjednaný konec smlouvy
              const todayIso = new Date().toLocaleDateString('sv-SE')
              const endIso = czToIso(c.end)
              terminateDateRef.current = endIso && endIso < todayIso ? endIso : todayIso
              const ci = cauceInfo(c, contracts, cauceSettlements)
              const cauceHeld = ci && ci.status === 'held'
              cauceChoiceRef.current = { mode: 'return', offset: '' }
              setConfirmDialog({
                title: 'Ukončit smlouvu',
                text: (
                  <div>
                    <div style={{ marginBottom: 12 }}>Smlouva zůstane v Platbách a historii až do posledního dne nájmu včetně. Předmět nájmu se od následujícího dne uvolní.</div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--text2)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.4px' }}>Poslední den nájmu</label>
                    <input type="date" className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'pointer', boxSizing: 'border-box' }}
                      defaultValue={terminateDateRef.current}
                      onChange={e => { terminateDateRef.current = e.target.value }} />
                    {cauceHeld ? <CauceSettleFields amount={ci.amount} debt={tenantDebtForContract(c, { payments, contracts, assets })}
                      onChange={v => { cauceChoiceRef.current = v }} />
                      : <TenantDebtNotice debt={tenantDebtForContract(c, { payments, contracts, assets })} />}
                    {c.status === 'active' && (
                      <div style={{ marginTop: 14, padding: '10px 12px', background: 'var(--tone-blue-soft)', border: '1px solid var(--tone-blue-border)', borderRadius: 10, fontSize: 12.5, color: 'var(--text2)' }}>
                        Přichází na předmět nový nájemce?
                        <button type="button" className="btn btn-sm btn-tone-blue" style={{ marginLeft: 8, fontWeight: 700 }}
                          onClick={() => { setConfirmDialog(null); setChangeFor(c) }}>👤 Změna nájemce</button>
                        <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 4 }}>Ukončí tuto smlouvu a rovnou založí smlouvu novému nájemci.</div>
                      </div>
                    )}
                  </div>
                ),
                okLabel: 'Ukončit smlouvu',
                onOk: () => {
                  const iso = terminateDateRef.current
                  if (!iso) { showToast('Zadejte poslední den nájmu.', 'warning'); return }
                  const startIso = czToIso(c.start)
                  if (startIso && iso < startIso) { showToast('Poslední den nájmu je před začátkem smlouvy.', 'warning'); return }
                  archiveContract(id, isoToCz(iso))
                  if (cauceHeld) {
                    const st = settlementFromChoice(c.id, ci.amount, cauceChoiceRef.current, isoToCz(iso))
                    if (st) saveCauceSettlement(st)
                  }
                  onClose()
                },
              })
            }}
          >
            📦 Ukončit smlouvu
          </button>
          <button
            className="btn btn-sm btn-tone-red"
            style={{ flex: 1 }}
            onClick={() => setConfirmDialog({
              title: 'Smazat smlouvu?',
              text: 'Smlouva bude přesunuta do koše. Odtud ji lze obnovit.',
              danger: true, okLabel: 'Přesunout do koše',
              onOk: () => { deleteContract(id); onClose() }
            })}
          >
            🗑 Přesunout do koše
          </button>
        </div>}

      </div>
    )
  }

  // Determine header meta based on type + asset type
  const getHeaderMeta = () => {
    if (type === 'tenant') return TYPE_META.tenant
    if (type === 'contract') {
      const c = contracts.find(x => x.id === id)
      const a = c ? assets.find(x => x.id === c.assetId) : null
      return TYPE_META[a?.type] || TYPE_META.contract
    }
    if (type === 'asset') {
      const a = assets.find(x => x.id === id)
      return TYPE_META[a?.type] || TYPE_META.residential
    }
    return TYPE_META.contract
  }

  const getTitle = () => {
    if (type === 'tenant') { const t = tenants.find(x => x.id === id); return t?.name || 'Nájemce' }
    if (type === 'asset')  { const a = assets.find(x => x.id === id);  return a?.unit || 'Předmět nájmu' }
    if (type === 'contract') {
      const c = contracts.find(x => x.id === id)
      const a = c ? assets.find(x => x.id === c.assetId) : null
      return a?.unit || 'Smlouva'
    }
    return ''
  }

  const getSubtitle = () => {
    if (type === 'tenant') {
      const t = tenants.find(x => x.id === id)
      const ac = contracts.filter(c => c.tenantId === id && isContractOccupying(c))
      return ac.length > 0 ? `${ac.length} ${ac.length === 1 ? 'platná smlouva' : ac.length < 5 ? 'platné smlouvy' : 'platných smluv'}` : 'Žádná platná smlouva'
    }
    if (type === 'asset') {
      const a = assets.find(x => x.id === id); return a?.subject || ''
    }
    if (type === 'contract') {
      const c = contracts.find(x => x.id === id)
      const a = c ? assets.find(x => x.id === c.assetId) : null
      return a?.subject || ''
    }
    return ''
  }

  const meta = getHeaderMeta()

  return (
    <>
      {/* Backdrop */}
      <div
        className="modal-backdrop"
        onClick={handleCloseAll}
        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 200, backdropFilter: 'blur(4px)' }}
      />

      {/* Positioning wrapper – flex centering, no transform conflicts */}
      <div style={{ position: 'fixed', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 201, pointerEvents: 'none' }}>
        {/* Animated modal card */}
        <div
          ref={detailCardRef}
          className={`${closing ? 'modal-card-out' : 'modal-card'} rf-detail-card`}
          style={{
            pointerEvents: 'all',
            width: 'min(900px, calc(94vw / var(--ui-zoom, 1)))', maxHeight: 'calc(90vh / var(--ui-zoom, 1))',
            background: 'var(--bg)', borderRadius: 22,
            display: 'flex', flexDirection: 'column',
            boxShadow: '0 32px 80px rgba(0,0,0,0.3)',
            overflow: 'hidden',
          }}
        >
        {/* Gradient header */}
        <div className={meta.headerClass} style={{ padding: '28px 32px 22px', position: 'relative', overflow: 'hidden', flexShrink: 0 }}>
          {/* Decorative circles */}
          <div style={{ position: 'absolute', top: -30, right: -30, width: 140, height: 140, borderRadius: '50%', background: 'rgba(255,255,255,0.07)' }} />
          <div style={{ position: 'absolute', bottom: -20, right: 60, width: 90, height: 90, borderRadius: '50%', background: 'rgba(255,255,255,0.05)' }} />
          <div style={{ position: 'absolute', top: 10, right: 120, width: 50, height: 50, borderRadius: '50%', background: 'rgba(255,255,255,0.06)' }} />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'relative', zIndex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
              <div style={{ width: 60, height: 60, borderRadius: 18, background: 'rgba(255,255,255,0.18)', border: '2px solid rgba(255,255,255,0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26, backdropFilter: 'blur(8px)', flexShrink: 0 }}>
                {meta.icon}
              </div>
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.65)', textTransform: 'uppercase', letterSpacing: '1.5px', marginBottom: 4 }}>{meta.label}</div>
                <div style={{ fontSize: 22, fontWeight: 900, color: '#fff', lineHeight: 1.2, textShadow: '0 2px 8px rgba(0,0,0,0.2)' }}>{getTitle()}</div>
                {getSubtitle() && <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.72)', marginTop: 4 }}>{getSubtitle()}</div>}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              {/* Detail otevřený z jiného detailu – kam se vrátí Esc / ✕ */}
              {backLabel && (
                <button onClick={handleClose} title="Zpět (Esc)"
                  style={{ background: 'rgba(255,255,255,0.18)', border: '1px solid rgba(255,255,255,0.25)', height: 38, maxWidth: 260, padding: '0 14px', borderRadius: 10, cursor: 'pointer', color: '#fff', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', backdropFilter: 'blur(4px)' }}
                >← {backLabel}</button>
              )}
              <button
                onClick={handleClose}
                title={backLabel ? 'Zpět (Esc)' : 'Zavřít (Esc)'}
                style={{ background: 'rgba(255,255,255,0.18)', border: '1px solid rgba(255,255,255,0.25)', width: 38, height: 38, borderRadius: 10, cursor: 'pointer', color: '#fff', fontSize: 18, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, backdropFilter: 'blur(4px)' }}
              >✕</button>
            </div>
          </div>
        </div>

        {/* Scrollable content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '0' }}>
          {type === 'tenant'   && renderTenant()}
          {type === 'asset'    && renderAsset()}
          {type === 'contract' && renderContract()}
        </div>
      </div>{/* /animated card */}
      </div>{/* /positioning wrapper */}

      {confirmDialog && (
        <ConfirmDialog {...confirmDialog} onClose={() => setConfirmDialog(null)} />
      )}
      {saldoPay && (() => {
        const { it } = saldoPay
        const MONTHS_SP = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec']
        const amt = Number(String(saldoPay.amount).replace(',', '.'))
        const valid = !isNaN(amt) && amt > 0 && !!saldoPay.date
        const confirm = async () => {
          if (!valid) return
          setLastPayDate(saldoPay.date)
          const d = new Date(saldoPay.date)
          await addPayment({
            contractId: it.groupLabel ? `group:${it.groupLabel}` : it.contractId,
            groupLabel: it.groupLabel || null,
            month: it.key,
            amount: amt,
            status: 'paid',
            date: d.toLocaleDateString('cs-CZ'),
            paymentType: it.kind === 'deposit' ? 'deposit' : 'rent',
            note: saldoPay.note || '',
          })
          setSaldoPay(null)
          showToast(`Zapsána úhrada ${amt.toLocaleString('cs-CZ')} Kč za ${MONTHS_SP[it.m].toLowerCase()} ${it.y}.`, 'success')
        }
        return (
          <DialogShell icon="💳" title="Potvrdit úhradu" width={400} onClose={() => setSaldoPay(null)}
            subtitle={`${it.label} · ${it.kind === 'deposit' ? 'zálohy' : 'nájem'} · 📅 ${MONTHS_SP[it.m]} ${it.y}`}
            footer={<>
              <button className="btn" onClick={() => setSaldoPay(null)}>Zrušit</button>
              <button className="btn btn-primary" style={{ fontWeight: 700, opacity: valid ? 1 : 0.5 }} disabled={!valid} onClick={confirm}>✓ Potvrdit úhradu</button>
            </>}>
            <label className="dlg-lbl">Částka (Kč)</label>
            <input type="number" className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'text', marginBottom: 12, boxSizing: 'border-box' }}
              value={saldoPay.amount} onChange={e => setSaldoPay({ ...saldoPay, amount: e.target.value })} />
            <PayAmountHint amount={saldoPay.amount} expected={it.groupLabel ? it.groupExpected : it.expected} style={{ margin: '-8px 0 12px' }} />
            <label className="dlg-lbl">Termín přijetí platby</label>
            <input type="date" className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'pointer', marginBottom: 6, boxSizing: 'border-box' }}
              value={saldoPay.date} onChange={e => setSaldoPay({ ...saldoPay, date: e.target.value })} />
            {saldoPay.date !== todayIso() && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--text3)', marginBottom: 12 }}>
                📌 Předvyplněno naposledy použité datum
                <button type="button" className="btn btn-sm" style={{ padding: '1px 8px', fontSize: 11 }} onClick={() => setSaldoPay({ ...saldoPay, date: todayIso() })}>Dnes</button>
              </div>
            )}
            <label className="dlg-lbl" style={{ marginTop: 6 }}>Poznámka (nepovinné)</label>
            <input className="btn" style={{ width: '100%', textAlign: 'left', cursor: 'text', boxSizing: 'border-box' }} placeholder="Např. hotovost, přeplatek…"
              value={saldoPay.note} onChange={e => setSaldoPay({ ...saldoPay, note: e.target.value })} />
            {it.groupLabel && <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 10 }}>Platba skupiny „{it.groupLabel}“ za celý měsíc (předpis skupiny).</div>}
          </DialogShell>
        )
      })()}
      {cauceFor && <CauceSettleDialog contract={cauceFor} onClose={() => setCauceFor(null)} />}
      {noteFor && <DebtNoteDialog tenantId={noteFor.tenantId} firm={noteFor.firm} tenantName={noteFor.tenantName} onClose={() => setNoteFor(null)} />}
      {changeFor && (
        <ChangeTenantDialog contract={changeFor} onClose={() => setChangeFor(null)} onDone={() => { setChangeFor(null); onClose() }} />
      )}
      {editDoc && <DocumentEditDialog doc={editDoc} onClose={() => setEditDoc(null)} />}
      {amendFor && (
        <GroupAmendmentDialog contract={amendFor} onClose={() => setAmendFor(null)} onDone={() => setAmendFor(null)} />
      )}
      {renewFor && (
        <RenewContractsDialog contract={renewFor} onClose={() => setRenewFor(null)} onDone={() => { setRenewFor(null); onClose() }} />
      )}
    </>
  )
}