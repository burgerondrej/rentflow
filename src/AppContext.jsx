import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import ConfirmDialog from './ConfirmDialog.jsx'
import { flushSync } from 'react-dom'
import { notePaid } from './StatusUI.jsx'
import { prefersReducedMotion } from './UI.jsx'
import { parseDate, toCzDate, getEffectiveValuesToday, getEffectiveValuesAt, firmOf, contractSubject, isContractOccupying, hasSuccessor, tenancySince, autoEndCandidates, autoEndKey } from './utils.js'

const AppContext = createContext()

// ─────────────────────────────────────────
// TAURI BRIDGE
// Abstrakce – funguje v Tauri i při "npm run dev" bez Tauri
// ─────────────────────────────────────────
const isTauri = typeof window !== 'undefined' && window.__TAURI__ !== undefined

async function invoke(command, args = {}) {
  if (isTauri) {
    return window.__TAURI__.tauri.invoke(command, args)
  }
  // Dev fallback – vrátí prázdná data, aby aplikace nespadla
  console.warn(`[DEV] Tauri not available – command: ${command}`, args)
  return null
}

// ─────────────────────────────────────────
// PROVIDER
// ─────────────────────────────────────────
export function AppProvider({ children }) {
  const [tenants, setTenants] = useState([])
  const [assets, setAssets] = useState([])
  const [contracts, setContracts] = useState([])
  const [payments, setPayments] = useState([])
  const [tasks, setTasks] = useState([])
  const [revisions, setRevisions] = useState([])
  const [documents, setDocuments] = useState([])
  const [trash, setTrash] = useState([])
  const [logs, setLogs] = useState([])
  const [operationalCosts, setOperationalCosts] = useState([])
  const [cauceSettlements, setCauceSettlements] = useState([]) // vypořádání kaucí (contractId → vráceno / započteno)
  const [contractOrder, setContractOrder] = useState(null)       // ruční pořadí smluv (Smlouvy, Platby) – v DB app_prefs, dřív localStorage
  const [floorPlans, setFloorPlans] = useState([])             // půdorysy pater budov (Portfolio → Půdorysy)
  const [debtNotes, setDebtNotes] = useState([])               // poznámky k dlužníkům (nájemce + firma)
  const [noteSections, setNoteSections] = useState([])         // vlastní sekce poznámek (pod firmou / budovou / sekcí)
  const [notes, setNotes] = useState([])                       // poznámky (záznamy s datem) ke smlouvám a nájemcům
  const [groupAmendments, setGroupAmendments] = useState([])   // dodatky k nájemní smlouvě nad skupinou prostorů (historie)
  const [autoEnd, setAutoEnd] = useState({ list: [], keep: [] }) // automaticky ukončené smlouvy (app_prefs „auto_ended“)
  const [meterReadings, setMeterReadings] = useState([])       // stavy měřidel ke smlouvám
  const [subjectData, setSubjectData] = useState([])
  const [mainObjects, setMainObjects] = useState([])
  const [objectFirms, setObjectFirms] = useState([]) // [{ name, firm }] – budova → firma
  const [navSelection, setNavSelection] = useState(null) // výběr firma/sekce předaný mezi obrazovkami (Dashboard → Platby)
  const [loading, setLoading] = useState(true)
  // Po načtení se úvodní obrazovka plynule rozplyne (zvětší + zprůhlední) a odhalí aplikaci
  const [splashOut, setSplashOut] = useState(false)
  const prevLoadingRef = useRef(true)
  useEffect(() => {
    const was = prevLoadingRef.current
    prevLoadingRef.current = loading
    if (!was || loading || prefersReducedMotion()) return
    setSplashOut(true)
    const tm = setTimeout(() => setSplashOut(false), 650)
    return () => clearTimeout(tm)
  }, [loading])
  const [splashStatus, setSplashStatus] = useState('Spouštím RentFlow…')
  const [currentUser, setCurrentUserState] = useState(() => localStorage.getItem('rentflow_user') || 'Ondra')
  const isReadOnly = currentUser === 'Pavel'
  const setCurrentUser = (user) => {
    localStorage.setItem('rentflow_user', user)
    setCurrentUserState(user)
  }
  const [theme, setThemeState] = useState(() => localStorage.getItem('rentflow_theme') || 'light')
  const setTheme = (valOrFn) => {
    const next = typeof valOrFn === 'function' ? valOrFn(theme) : valOrFn
    localStorage.setItem('rentflow_theme', next)
    // Plynulé prolnutí světlého a tmavého režimu (View Transitions); bez podpory / s vypnutými animacemi přepne hned
    const apply = () => {
      document.documentElement.setAttribute('data-theme', next === 'dark' ? 'dark' : '')
      flushSync(() => setThemeState(next))
    }
    if (document.startViewTransition && !prefersReducedMotion() && next !== theme) document.startViewTransition(apply).ready.catch(() => {})
    else setThemeState(next)
  }

  // ─── TOAST NOTIFIKACE ───
  const [toast, setToast] = useState(null)
  const toastTimerRef = useRef(null)
  const showToast = useCallback((message, type = 'error') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast({ message, type, id: Date.now() })
    toastTimerRef.current = setTimeout(() => setToast(null), 4500)
  }, [])

  // ─── SPOLEČNÉ POTVRZOVACÍ OKNO (nevratné akce: zrušení platby, archivace, mazání…) ───
  // confirmAction({ title, text, okLabel, danger, onOk }) – akce proběhne až po potvrzení
  const [confirmReq, setConfirmReq] = useState(null)
  const confirmAction = useCallback((req) => setConfirmReq(req), [])

  // ─── ZÁLOHA PŘI ZAVŘENÍ (Rust ji spustí jen při změnách od poslední zálohy; Pavel nikdy) ───
  useEffect(() => {
    if (!isTauri) return
    invoke('set_close_backup', { enabled: !isReadOnly }).catch(() => {})
  }, [isReadOnly])
  useEffect(() => {
    if (!isTauri) return
    let unlisten = null
    import('@tauri-apps/api/event').then(({ listen }) =>
      listen('backup-on-close', () => showToast('💾 Zálohuji před zavřením… (kopie DB + Google Disk)', 'success'))
    ).then(u => { unlisten = u }).catch(() => {})
    return () => { if (unlisten) unlisten() }
  }, [showToast])

  // Guard pro read-only – Pavel nesmí zapisovat
  const guardWrite = () => {
    if (isReadOnly) {
      showToast('Přihlášen v režimu pouze ke čtení (Pavel). Žádné změny nelze uložit.', 'warning')
      return true
    }
    return false
  }

  // ─── POČÁTEČNÍ NAČTENÍ DAT Z DATABÁZE ───
  useEffect(() => {
    const load = async () => {
      try {
        setSplashStatus('Připojuji databázi…')
        await new Promise(r => setTimeout(r, 300))
        setSplashStatus('Načítám nájemníky…')
        const t = await invoke('get_tenants')
        if (t) setTenants(t)

        setSplashStatus('Načítám předměty nájmu…')
        const a = await invoke('get_assets')
        if (a) setAssets(a)

        setSplashStatus('Načítám smlouvy…')
        const c = await invoke('get_contracts')
        if (c) setContracts(c)

        setSplashStatus('Načítám platby a úkoly…')
        const [p, k, r, d, tr, l, oc] = await Promise.all([
          invoke('get_payments'),
          invoke('get_tasks'),
          invoke('get_revisions'),
          invoke('get_documents'),
          invoke('get_trash'),
          invoke('get_logs'),
          invoke('get_operational_costs'),
        ])
        if (p) setPayments(p)
        if (k) setTasks(k)
        if (r) setRevisions(r)
        if (d) setDocuments(d)
        if (tr) setTrash(tr)
        if (l) setLogs(l)
        if (oc) setOperationalCosts(oc)
        const [cs, dn, mr, fp] = await Promise.all([
          invoke('get_cauce_settlements').catch(() => []), invoke('get_debt_notes').catch(() => []), invoke('get_meter_readings').catch(() => []),
          invoke('get_floor_plans').catch(() => []),
        ])
        if (fp) setFloorPlans(fp)
        invoke('get_group_amendments').then(g => { if (Array.isArray(g)) setGroupAmendments(g) }).catch(() => {})
        invoke('get_notes').then(n => { if (Array.isArray(n)) setNotes(n) }).catch(() => {})
        invoke('get_note_sections').then(n => { if (Array.isArray(n)) setNoteSections(n) }).catch(() => {})
        // Pořadí smluv z DB; při prvním spuštění převzít dosavadní pořadí z tohoto počítače (localStorage)
        try {
          const raw = await invoke('get_pref', { key: 'contract_order' }).catch(() => null)
          let order = raw ? JSON.parse(raw) : null
          if (!Array.isArray(order)) {
            const local = JSON.parse(localStorage.getItem('rf_contract_order') || 'null')
            if (Array.isArray(local) && local.length) {
              order = local
              if (localStorage.getItem('rentflow_user') !== 'Pavel') invoke('set_pref', { key: 'contract_order', value: JSON.stringify(local) }).catch(() => {})
            }
          }
          if (Array.isArray(order)) setContractOrder(order)
        } catch { /* pořadí je jen pohodlí */ }
        if (cs) setCauceSettlements(cs)
        if (dn) setDebtNotes(dn)
        if (mr) setMeterReadings(mr)
        // Oznámení o automatickém prodloužení smluv (Rust je provede při startu a zapíše do historie) – každé jen jednou
        try {
          const seen = new Set(JSON.parse(localStorage.getItem('rf_seen_autorenew') || '[]'))
          const fresh = (l || []).filter(x => x.action === 'Automatické prodloužení' && !seen.has(x.id))
          if (fresh.length) {
            const items = fresh.map(x => (x.detail || '').replace(/^Automaticky prodloužena smlouva: /, '').replace(/ \[[^\]]*\]$/, ''))
            setTimeout(() => showToast(`🔁 Automaticky prodlouženo (${fresh.length}): ${items.join(' · ')}`, 'success'), 1500)
            fresh.forEach(x => seen.add(x.id))
            localStorage.setItem('rf_seen_autorenew', JSON.stringify([...seen].slice(-200)))
          }
        } catch { /* ignore */ }

        setSplashStatus('Načítám konfiguraci…')
        const [subj, objs, objFirms] = await Promise.all([
          invoke('get_subjects'),
          invoke('get_objects'),
          invoke('get_object_firms').catch(() => []),
        ])
        if (subj) setSubjectData(subj)
        if (objs) setMainObjects(objs)
        if (objFirms) setObjectFirms(objFirms)

        setSplashStatus('Vše připraveno ✓')
        await new Promise(r => setTimeout(r, 400))
      } catch (err) {
        console.error('Chyba při načítání dat:', err)
        setSplashStatus('Chyba při načítání — pokračuji…')
        await new Promise(r => setTimeout(r, 600))
      } finally {
        setLoading(false)
      }
    }
    load()
  }, [])

  // ─── Znovunačtení dat po změně firem / sekcí / budov (přejmenování mění odkazy v mnoha tabulkách) ───
  const reloadAll = async () => {
    const [a, c, d, r, k, oc, subj, objs, objFirms, l] = await Promise.all([
      invoke('get_assets'), invoke('get_contracts'), invoke('get_documents'), invoke('get_revisions'), invoke('get_tasks'),
      invoke('get_operational_costs'), invoke('get_subjects'), invoke('get_objects'), invoke('get_object_firms').catch(() => []), invoke('get_logs'),
    ])
    if (a) setAssets(a)
    if (c) setContracts(c)
    if (d) setDocuments(d)
    if (r) setRevisions(r)
    if (k) setTasks(k)
    if (oc) setOperationalCosts(oc)
    if (subj) setSubjectData(subj)
    if (objs) setMainObjects(objs)
    if (objFirms) setObjectFirms(objFirms)
    if (l) setLogs(l)
    // poznámky firem / budov se při přejmenování přepisují v DB
    invoke('get_notes').then(n => { if (Array.isArray(n)) setNotes(n) }).catch(() => {})
    invoke('get_note_sections').then(n => { if (Array.isArray(n)) setNoteSections(n) }).catch(() => {})
  }

  // Správa firem a sekcí (Nastavení): záloha → operace → znovunačtení. Vrací true/false.
  const manageSubjects = async (command, args) => {
    if (guardWrite()) return false
    try {
      await invoke('create_backup')
      await invoke(command, { ...args, user: currentUser })
      await reloadAll()
      return true
    } catch (err) {
      console.error('manageSubjects error:', command, err)
      showToast(String(err?.message || err))
      try { await reloadAll() } catch { /* ignore */ }
      return false
    }
  }

  // ─── VÝPOČET UPOZORNĚNÍ (reaguje na živá data) ───
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  let realAlertsCount = 0
  contracts.filter(c => isContractOccupying(c) && !hasSuccessor(c, contracts)).forEach(c => {
    const d = parseDate(c.end)
    if (d && (d - today) / (1000 * 60 * 60 * 24) <= 60) realAlertsCount++
  })
  revisions.forEach(r => {
    const d = parseDate(r.lastDate)
    if (d) {
      d.setMonth(d.getMonth() + parseInt(r.interval || 12))
      if ((d - today) / (1000 * 60 * 60 * 24) <= 30) realAlertsCount++
    }
  })
  tasks.filter(t => t.status !== 'done').forEach(t => {
    if (t.deadline) {
      const d = new Date(t.deadline)
      if ((d - today) / (1000 * 60 * 60 * 24) <= 3) realAlertsCount++
    } else if (t.priority === 'Vysoká') {
      realAlertsCount++
    }
  })

  const unreadCount = realAlertsCount
  const urgentContracts = contracts.filter(c => {
    const d = parseDate(c.end)
    return isContractOccupying(c) && !hasSuccessor(c, contracts) && d && (d - today) / (1000 * 60 * 60 * 24) <= 30
  }).length

  // ─── POMOCNÝ LOG ───
  const addLog = useCallback(async (action, module, detail) => {
    try {
      const newLog = await invoke('add_log', {
        user: currentUser, action, module, detail
      })
      if (newLog) setLogs(prev => [newLog, ...prev])
    } catch (err) {
      console.error('Log error:', err)
    }
  }, [currentUser])

  // Pokud Tauri není dostupné (dev bez Tauri), použijeme lokální stav
  const addLogLocal = useCallback((action, module, detail) => {
    const newLog = {
      id: Date.now().toString(),
      timestamp: new Date().toLocaleString('cs-CZ'),
      user: currentUser,
      action, module, detail
    }
    setLogs(prev => [newLog, ...prev])
  }, [currentUser])

  const logAction = isTauri ? addLog : addLogLocal

  // ─────────────────────────────────────────
  // NÁJEMNÍCI
  // ─────────────────────────────────────────
  const addTenant = async (t) => {
    if (guardWrite()) return
    try {
      const result = await invoke('add_tenant', { tenant: t, user: currentUser })
      if (result) {
        setTenants(prev => [...prev, result])
        const freshLogs = await invoke('get_logs')
        if (freshLogs) setLogs(freshLogs)
        return result.id
      }
    } catch (err) {
      console.error('addTenant error:', err)
      showToast('Nepodařilo se uložit nájemce. Zkontroluj připojení k databázi.')
    }
  }

  const updateTenant = async (id, updates) => {
    if (guardWrite()) return
    try {
      const existing = tenants.find(x => x.id === id) || {}
      const updated = { ...existing, ...updates }
      await invoke('update_tenant', { id, tenant: updated, user: currentUser })
      setTenants(prev => prev.map(x => x.id === id ? updated : x))
    } catch (err) {
      console.error('updateTenant error:', err)
    }
  }

  const deleteTenant = async (id) => {
    if (guardWrite()) return
    const item = tenants.find(t => t.id === id)
    try {
      await invoke('delete_tenant', { id, name: item?.name || id, user: currentUser })
      setTenants(prev => prev.filter(t => t.id !== id))
      const [freshTrash, freshLogs] = await Promise.all([invoke('get_trash'), invoke('get_logs')])
      if (freshTrash) setTrash(freshTrash)
      if (freshLogs) setLogs(freshLogs)
    } catch (err) {
      console.error('deleteTenant error:', err)
    }
  }

  const archiveTenant = async (id) => {
    if (guardWrite()) return
    const item = tenants.find(t => t.id === id)
    if (!item) return
    await updateTenant(id, { ...item, status: 'archived' })
    logAction('Archivace', 'Nájemníci', `Archivován klient: ${item.name}`)
  }

  // ─────────────────────────────────────────
  // PŘEDMĚTY NÁJMU (Assets)
  // ─────────────────────────────────────────
  const addAsset = async (a) => {
    if (guardWrite()) return
    try {
      const result = await invoke('add_asset', { asset: a, user: currentUser })
      if (result) {
        setAssets(prev => [...prev, result])
        const freshLogs = await invoke('get_logs')
        if (freshLogs) setLogs(freshLogs)
        return result.id
      }
    } catch (err) {
      console.error('addAsset error:', err)
      showToast('Nepodařilo se uložit předmět nájmu. Zkontroluj připojení k databázi.')
    }
  }

  const updateAsset = async (id, updates) => {
    if (guardWrite()) return
    try {
      const existing = assets.find(x => x.id === id) || {}
      const updated = { ...existing, ...updates }
      await invoke('update_asset', { id, asset: updated, user: currentUser })
      setAssets(prev => prev.map(x => x.id === id ? updated : x))
    } catch (err) {
      console.error('updateAsset error:', err)
    }
  }

  // Přesun předmětu do jiné sekce (pronajímatel) a typu – ID zůstává, takže smlouvy, platby i dokumenty jdou s ním
  const moveAsset = async (id, updates) => {
    if (guardWrite()) return false
    const existing = assets.find(x => x.id === id)
    if (!existing) return false
    try {
      const updated = { ...existing, ...updates }
      await invoke('update_asset', { id, asset: updated, user: currentUser })
      setAssets(prev => prev.map(x => x.id === id ? updated : x))
      logAction('Úprava', 'Předměty', `Přesun předmětu ${updated.unit}: ${existing.subject} → ${updated.subject}`)
      return true
    } catch (err) {
      console.error('moveAsset error:', err)
      showToast('Přesun předmětu se nepovedl.')
      return false
    }
  }

  const deleteAsset = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_asset', { id, user: currentUser })
      setAssets(prev => prev.filter(a => a.id !== id))
      const [freshTrash, freshLogs] = await Promise.all([invoke('get_trash'), invoke('get_logs')])
      if (freshTrash) setTrash(freshTrash)
      if (freshLogs) setLogs(freshLogs)
    } catch (err) {
      console.error('deleteAsset error:', err)
    }
  }

  const archiveAsset = async (id) => {
    if (guardWrite()) return
    const item = assets.find(a => a.id === id)
    if (!item) return
    await updateAsset(id, { ...item, status: 'archived' })
    logAction('Archivace', 'Předměty', `Archivován předmět: ${item.unit}`)
  }

  // ─────────────────────────────────────────
  // SMLOUVY
  // ─────────────────────────────────────────
  const addContract = async (c) => {
    if (guardWrite()) return
    try {
      const result = await invoke('add_contract', { contract: c, user: currentUser })
      if (result) {
        setContracts(prev => [...prev, result])
        setAssets(prev => prev.map(a => a.id === c.assetId ? { ...a, status: 'occupied' } : a))
        const freshLogs = await invoke('get_logs')
        if (freshLogs) setLogs(freshLogs)
        return result.id
      }
    } catch (err) {
      console.error('addContract error:', err)
      showToast(typeof err === 'string' && err ? err : 'Nepodařilo se uložit smlouvu. Zkontroluj připojení k databázi.')
    }
  }

  const updateContract = async (id, updates) => {
    if (guardWrite()) return
    try {
      const existing = contracts.find(x => x.id === id) || {}
      const updated = { ...existing, ...updates }
      await invoke('update_contract', { id, contract: updated, user: currentUser })
      setContracts(prev => prev.map(x => x.id === id ? updated : x))
    } catch (err) {
      console.error('updateContract error:', err)
      showToast(typeof err === 'string' && err ? err : 'Nepodařilo se uložit smlouvu.')
    }
  }

  const deleteContract = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_contract', { id, user: currentUser })
      setContracts(prev => prev.filter(c => c.id !== id))
      const [freshTrash, freshLogs] = await Promise.all([invoke('get_trash'), invoke('get_logs')])
      if (freshTrash) setTrash(freshTrash)
      if (freshLogs) setLogs(freshLogs)
    } catch (err) {
      console.error('deleteContract error:', err)
    }
  }

  // „předmět – nájemce“ pro historii změn (Historie smlouvy podle něj dohledává záznamy); bez názvů ID
  const contractLogLabel = (c, tenantId = c?.tenantId) => {
    const unit = assets.find(a => a.id === c?.assetId)?.unit
    const tenant = tenants.find(t => t.id === tenantId)?.name
    return unit && tenant ? `${unit} – ${tenant}` : (c?.id || '')
  }

  // endDate (D. M. RRRR) = poslední den nájmu → smlouva zůstává v Platbách/historii do tohoto data
  const archiveContract = async (id, endDate) => {
    if (guardWrite()) return
    const item = contracts.find(c => c.id === id)
    if (!item) return
    await updateContract(id, { ...item, status: 'archived', ...(endDate ? { end: endDate } : {}) })
    // Asset se uvolní jen pokud na něm neexistuje jiná aktivní smlouva
    if (item.assetId) {
      const otherActive = contracts.some(c => c.id !== id && c.assetId === item.assetId && c.status === 'active')
      if (!otherActive) await updateAsset(item.assetId, { status: 'free' })
    }
    logAction('Archivace', 'Smlouvy', `Archivována smlouva: ${contractLogLabel(item)}${endDate ? ` (poslední den nájmu ${endDate})` : ''}`)
  }

  // Navazující smlouvy: items = [{ contract, rent }], newStart/newEnd = Date (newEnd null = neurčito).
  // Pořadí: záloha → ukončení staré (konec = den před novým začátkem, pokud stará končí později
  // nebo nemá konec) → založení nové se stejným nastavením a skupinou → znovunačtení z DB.
  // Zálohy/paušál/parking se převezmou v aktuálně platné výši (dodatky se nekopírují).
  const renewContracts = async (items, newStart, newEnd) => {
    if (guardWrite()) return false
    try {
      await invoke('create_backup')
      const dayBefore = new Date(newStart.getFullYear(), newStart.getMonth(), newStart.getDate() - 1)
      const oldEndCz = toCzDate(dayBefore)
      const newStartCz = toCzDate(newStart)
      const newEndCz = newEnd ? toCzDate(newEnd) : ''
      for (const { contract: old, rent } of items) {
        const oldEnd = parseDate(old.end)
        const endCz = (!oldEnd || oldEnd > dayBefore) ? oldEndCz : old.end
        await invoke('update_contract', { id: old.id, contract: { ...old, status: 'archived', end: endCz }, user: currentUser })
        const ev = getEffectiveValuesToday(old)
        const isIncluded = old.paymentFrequency === 'Zahrnuto v nájemném'
        await invoke('add_contract', {
          contract: {
            ...old,
            id: '',
            status: 'active',
            start: newStartCz,
            end: newEndCz,
            tenancySince: tenancySince(old, contracts) || newStartCz,
            rent: isIncluded ? 0 : (Number(rent) || 0),
            deposit: ev.deposit,
            depositWater: ev.depositWater,
            flatFee: ev.flatFee,
            parking: ev.parking,
            rentTotal: 0, // informativní součet za dobu smlouvy – u nové smlouvy neplatí
            amendments: [],
            addenda: [],
            energySettlements: [],
          },
          user: currentUser,
        })
      }
      const [freshContracts, freshAssets, freshLogs] = await Promise.all([invoke('get_contracts'), invoke('get_assets'), invoke('get_logs')])
      if (freshContracts) setContracts(freshContracts)
      if (freshAssets) setAssets(freshAssets)
      if (freshLogs) setLogs(freshLogs)
      logAction('Přidání', 'Smlouvy', `Navazující smlouvy (${items.length}) od ${newStartCz}${newEndCz ? ` do ${newEndCz}` : ''}`)
      return true
    } catch (err) {
      console.error('renewContracts error:', err)
      showToast('Navazující smlouvy se nepodařilo vytvořit. Zkontroluj Smlouvy, případně obnov zálohu.')
      // Načti skutečný stav z DB (část operací mohla proběhnout)
      try { const fresh = await invoke('get_contracts'); if (fresh) setContracts(fresh) } catch { /* ignore */ }
      return false
    }
  }

  // Změna nájemce na předmětu: záloha → stará smlouva archived s koncem = den před předávkou →
  // nová smlouva NOVÉHO nájemce na stejném předmětu (nastavení převzaté, dodatky a kauce ne).
  // opts: { old, tenantId, start: Date, end: Date|null, rent, cauce, keepDeposits, keepGroup }
  const changeTenant = async (opts) => {
    if (guardWrite()) return false
    const { old, tenantId, start, end, rent, cauce, keepDeposits, keepGroup } = opts
    try {
      await invoke('create_backup')
      const dayBefore = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 1)
      const oldEnd = parseDate(old.end)
      const endCz = (!oldEnd || oldEnd > dayBefore) ? toCzDate(dayBefore) : old.end
      await invoke('update_contract', { id: old.id, contract: { ...old, status: 'archived', end: endCz }, user: currentUser })
      const ev = getEffectiveValuesToday(old)
      const isIncluded = old.paymentFrequency === 'Zahrnuto v nájemném'
      await invoke('add_contract', {
        contract: {
          ...old,
          id: '',
          tenantId,
          status: 'active',
          start: toCzDate(start),
          end: end ? toCzDate(end) : '',
          tenancySince: toCzDate(start), // nový nájemce – vlastní začátek nájmu
          rent: isIncluded ? 0 : (Number(rent) || 0),
          cauce: Number(cauce) || 0,
          deposit: keepDeposits ? ev.deposit : 0,
          depositWater: keepDeposits ? ev.depositWater : 0,
          flatFee: ev.flatFee,
          parking: ev.parking,
          groupLabel: keepGroup ? old.groupLabel : null,
          rentTotal: 0,
          amendments: [],
          addenda: [],
          energySettlements: [],
          occupants: null, permanentResidents: null, coResidents: null, contractNotes: null, handoverDate: null,
          valorizationDate: null,
        },
        user: currentUser,
      })
      const [freshContracts, freshAssets, freshLogs] = await Promise.all([invoke('get_contracts'), invoke('get_assets'), invoke('get_logs')])
      if (freshContracts) setContracts(freshContracts)
      if (freshAssets) setAssets(freshAssets)
      if (freshLogs) setLogs(freshLogs)
      logAction('Přidání', 'Smlouvy', `Změna nájemce od ${toCzDate(start)}: ${contractLogLabel(old)} (předchozí smlouva do ${endCz}) → ${contractLogLabel(old, tenantId)}`)
      return true
    } catch (err) {
      console.error('changeTenant error:', err)
      showToast(`Změnu nájemce se nepodařilo dokončit (${String(err)}). Zkontroluj Smlouvy, případně obnov zálohu.`)
      try { const fresh = await invoke('get_contracts'); if (fresh) setContracts(fresh) } catch { /* ignore */ }
      return false
    }
  }

  // ─────────────────────────────────────────
  // AUTOMATICKÉ UKONČENÍ – stará smlouva po konci, za kterou už běží nová (autoEndCandidates). Jen admin, 1× po spuštění.
  // Konec smlouvy se nemění (platby i historie zůstávají). Stav v app_prefs „auto_ended“:
  // list = ukončené k zobrazení na Dashboardu do „Beru na vědomí“, keep = vrácené zpět (znovu se neukončí).
  // ─────────────────────────────────────────
  const autoEndRan = useRef(false)
  const saveAutoEnd = async (st) => {
    setAutoEnd(st)
    await invoke('set_pref', { key: 'auto_ended', value: JSON.stringify(st) })
  }
  useEffect(() => {
    if (loading) return
    const run = async () => {
      let st
      try {
        const raw = JSON.parse(await invoke('get_pref', { key: 'auto_ended' }) || '{}')
        st = { list: raw.list || [], keep: raw.keep || [] }
      } catch (err) { console.error('auto_ended:', err); return } // bez seznamu „neukončovat“ raději nic neměnit
      setAutoEnd(st)
      if (isReadOnly || autoEndRan.current) return
      autoEndRan.current = true
      const due = autoEndCandidates(contracts, assets, st.keep)
      if (!due.length) return
      let done = 0
      try {
        await invoke('create_backup')
        for (const { contract: c, next } of due) {
          const updated = { ...c, status: 'archived' }
          await invoke('update_contract', { id: c.id, contract: updated, user: 'Systém' })
          setContracts(prev => prev.map(x => x.id === c.id ? updated : x))
          st = { ...st, list: [...st.list.filter(x => x.id !== c.id), { id: c.id, end: c.end, nextId: next.id }] }
          await saveAutoEnd(st)
          await invoke('add_log', { user: 'Systém', action: 'Automatické ukončení', module: 'Smlouvy',
            detail: `Automaticky ukončena smlouva: ${contractLogLabel(c)} (poslední den nájmu ${c.end}), pokračuje nová smlouva od ${next.start}` })
          done++
        }
      } catch (err) {
        console.error('autoEnd error:', err)
        showToast(`Automatické ukončení smluv se nepodařilo dokončit (${String(err)}).`)
      }
      const freshLogs = await invoke('get_logs').catch(() => null)
      if (freshLogs) setLogs(freshLogs)
      if (done) showToast(`⌛ Automaticky ukončeno: ${done} ${done === 1 ? 'smlouva' : done < 5 ? 'smlouvy' : 'smluv'} – přehled je na Dashboardu.`, 'success')
    }
    run()
  }, [loading, isReadOnly])

  const undoAutoEnd = async (id) => {
    if (guardWrite()) return
    const c = contracts.find(x => x.id === id)
    if (!c) return
    try {
      const updated = { ...c, status: 'active' }
      // nejdřív „neukončovat“, až pak obnovit – jinak by ji další spuštění mohlo znovu ukončit
      await saveAutoEnd({ list: autoEnd.list.filter(x => x.id !== id), keep: [...autoEnd.keep, autoEndKey(c)] })
      await invoke('update_contract', { id, contract: updated, user: currentUser })
      setContracts(prev => prev.map(x => x.id === id ? updated : x))
      logAction('Obnova', 'Smlouvy', `Vráceno automatické ukončení smlouvy: ${contractLogLabel(c)} (konec ${c.end})`)
    } catch (err) { console.error('undoAutoEnd error:', err); showToast('Smlouvu se nepodařilo vrátit: ' + err) }
  }
  const acknowledgeAutoEnded = async () => {
    if (guardWrite()) return
    try { await saveAutoEnd({ ...autoEnd, list: [] }) } catch (err) { console.error('acknowledgeAutoEnded error:', err); showToast('Nepodařilo se uložit: ' + err) }
  }

  // ─────────────────────────────────────────
  // DODATEK KE SMLOUVĚ NAD SKUPINOU PROSTORŮ (v1.6.3)
  // plan = { base, groupLabel, createGroup, number, signedDate (CZ), effective: Date,
  //          kept: [{ contract, rent, deposit, depositWater, flatFee }], removed: [contract],
  //          added: [{ asset, rent, deposit, depositWater, flatFee }], cauceAfter, note, doc: { relatedId, ext, name } | null }
  // Pořadí: záloha → odebrané prostory skončí den před účinností → změny hodnot = dodatky smluv
  // (smlouva mimo skupinu se při založení skupiny ukončí a naváže novou smlouvou ve skupině – kvůli historii plateb)
  // → přidané prostory = nové smlouvy ve skupině → kauce (převod z odebraných) → dokument → záznam do historie.
  // ─────────────────────────────────────────
  const applyGroupAmendment = async (plan) => {
    if (guardWrite()) return false
    const { base, createGroup, number, signedDate, effective, kept, removed, added, cauceAfter, note, doc } = plan
    const groupLabel = (plan.groupLabel || '').trim()
    const num = String(number || '').trim()
    const title = num ? `Dodatek č. ${num}` : 'Dodatek'
    try {
      await invoke('create_backup')
      const effCz = toCzDate(effective)
      const dayBefore = new Date(effective.getFullYear(), effective.getMonth(), effective.getDate() - 1)
      const dayBeforeCz = toCzDate(dayBefore)
      const assetOf = (c) => assets.find(a => a.id === c.assetId)
      const sizeOf = (a) => Number(String(a?.size || '').replace(',', '.').replace(/[^\d.]/g, '')) || 0
      const evAt = (c) => getEffectiveValuesAt(c, effective)
      const snap = (c, v, a = assetOf(c)) => ({ id: c.id, assetId: c.assetId, unit: a?.unit || '?', size: sizeOf(a),
        rent: Number(v.rent) || 0, deposit: Number(v.deposit) || 0, depositWater: Number(v.depositWater) || 0, flatFee: Number(v.flatFee) || 0 })
      const before = [...kept.map(k => k.contract), ...removed].map(c => snap(c, evAt(c)))
      const cauceBefore = [...kept.map(k => k.contract), ...removed].reduce((s, c) => s + (Number(c.cauce) || 0), 0)
      const endOld = (c) => { const oe = parseDate(c.end); return (!oe || oe > dayBefore) ? dayBeforeCz : c.end }

      // 1) Odebrané prostory – smlouva skončí den před účinností
      for (const c of removed) {
        await invoke('update_contract', { id: c.id, contract: { ...c, status: 'archived', end: endOld(c) }, user: currentUser })
      }

      // 2) Ponechané prostory
      const after = [] // { contract (aktuální podoba), values, kind }
      const changedIds = []
      let groupCreatedFrom = null
      for (const k of kept) {
        const c = k.contract
        const ev = evAt(c)
        const nv = { rent: Number(k.rent) || 0, deposit: Number(k.deposit) || 0, depositWater: Number(k.depositWater) || 0, flatFee: Number(k.flatFee) || 0 }
        const diff = (f) => Math.round(nv[f] * 100) !== Math.round((Number(ev[f]) || 0) * 100)
        const changed = ['rent', 'deposit', 'depositWater', 'flatFee'].some(diff)
        if (createGroup && !c.groupLabel) {
          // smlouva mimo skupinu → ukončit a navázat novou smlouvou ve skupině (dřívější platby zůstanou u staré smlouvy)
          await invoke('update_contract', { id: c.id, contract: { ...c, status: 'archived', end: dayBeforeCz }, user: currentUser })
          const created = await invoke('add_contract', { contract: {
            ...c, id: '', status: 'active', start: effCz, groupLabel,
            tenancySince: tenancySince(c, contracts) || c.start || effCz,
            rent: nv.rent, deposit: nv.deposit, depositWater: nv.depositWater, flatFee: nv.flatFee, parking: Number(ev.parking) || 0,
            rentTotal: 0, amendments: [], addenda: [], energySettlements: [],
          }, user: currentUser })
          groupCreatedFrom = c.id
          after.push({ contract: created, values: nv, kind: 'continued', from: c.id })
          changedIds.push(created.id)
        } else {
          if (changed) {
            await invoke('add_amendment', { amendment: {
              id: '', contractId: c.id, effectiveFrom: effCz,
              rent: diff('rent') ? nv.rent : null, deposit: diff('deposit') ? nv.deposit : null,
              depositWater: diff('depositWater') ? nv.depositWater : null, flatFee: diff('flatFee') ? nv.flatFee : null,
              parking: null, note: `${title} ke smlouvě${groupLabel ? ` (skupina „${groupLabel}“)` : ''}`,
            }, user: currentUser })
            changedIds.push(c.id)
          }
          after.push({ contract: c, values: nv, kind: changed ? 'changed' : 'kept' })
        }
      }

      // 3) Přidané prostory – nová smlouva ve skupině (nastavení podle výchozí smlouvy)
      const tpl = after[0]?.contract || base
      const tplType = assetOf(tpl)?.type
      const keptCauce = after.reduce((s, x) => s + (Number(x.contract.cauce) || 0), 0)
      const target = Math.max(0, Number(cauceAfter) || 0)
      const delta = target - keptCauce
      const addedIds = []
      for (let i = 0; i < added.length; i++) {
        const ad = added[i]
        const nv = { rent: Number(ad.rent) || 0, deposit: Number(ad.deposit) || 0, depositWater: Number(ad.depositWater) || 0, flatFee: Number(ad.flatFee) || 0 }
        const created = await invoke('add_contract', { contract: {
          tenantId: base.tenantId, assetId: ad.asset.id, id: '', status: 'active',
          start: effCz, end: tpl.end || '', tenancySince: effCz,
          rent: nv.rent, deposit: nv.deposit, depositWater: nv.depositWater, flatFee: nv.flatFee, parking: 0,
          cauce: i === 0 && delta > 0 ? delta : 0,
          dueDay: tpl.dueDay || '', terminationMonths: tpl.terminationMonths, renewalMethod: tpl.renewalMethod || '',
          valorizationEnabled: tpl.valorizationEnabled ?? null, valorizationDate: '', invoiceDue: tpl.invoiceDue || '',
          contractVersion: tpl.contractVersion || '', paymentFrequency: tpl.paymentFrequency || 'Měsíčně',
          billingSubject: ad.asset.type === tplType ? (tpl.billingSubject || '') : '', vatExempt: tpl.vatExempt,
          groupLabel, autoRenewalType: tpl.autoRenewalType || '', calendarYearBilling: tpl.calendarYearBilling || false,
          contractNotes: '', amendments: [], addenda: [], energySettlements: [], rentTotal: 0,
        }, user: currentUser })
        await invoke('update_asset', { id: ad.asset.id, asset: { ...ad.asset, status: 'occupied' }, user: currentUser })
        after.push({ contract: created, values: nv, kind: 'added' })
        addedIds.push(created.id)
      }

      // 4) Kauce celé smlouvy: převod z odebraných prostorů + případná změna výše (nese ji první přidaný, jinak první ponechaný prostor)
      const carrier = added.length ? after.find(x => x.kind === 'added')?.contract : after[0]?.contract
      if (delta > 0 && !added.length && carrier) {
        await invoke('update_contract', { id: carrier.id, contract: { ...carrier, cauce: (Number(carrier.cauce) || 0) + delta }, user: currentUser })
      } else if (delta < 0) {
        // snížení kauce – postupně u ponechaných prostorů
        let rest = -delta
        for (const x of after) {
          if (rest <= 0 || x.kind === 'added') continue
          const cur = Number(x.contract.cauce) || 0
          if (cur <= 0) continue
          const cut = Math.min(cur, rest)
          rest -= cut
          await invoke('update_contract', { id: x.contract.id, contract: { ...x.contract, cauce: cur - cut }, user: currentUser })
        }
      }
      if (carrier) {
        for (const c of removed) {
          if ((Number(c.cauce) || 0) <= 0) continue
          await invoke('save_cauce_settlement', { settlement: { contractId: c.id, date: dayBeforeCz, returned: 0, offsetAmount: 0,
            note: `Převedeno ${num ? `dodatkem č. ${num}` : 'dodatkem'} ke smlouvě${groupLabel ? ` (skupina „${groupLabel}“)` : ''}`, transferredTo: carrier.id }, user: currentUser })
        }
      }

      // 5) Uvolnění odebraných předmětů (jako Ukončit smlouvu)
      for (const c of removed) {
        const a = assetOf(c)
        const otherActive = contracts.some(o => o.id !== c.id && o.assetId === c.assetId && o.status === 'active' && !removed.some(r => r.id === o.id))
        if (a && !otherActive && !added.some(x => x.asset.id === a.id)) await invoke('update_asset', { id: a.id, asset: { ...a, status: 'free' }, user: currentUser })
      }

      // 6) Dokument dodatku ke všem dotčeným smlouvám (jeden soubor)
      if (doc && doc.relatedId) {
        const linked = [...after.filter(x => x.kind !== 'kept').map(x => x.contract), ...removed]
        if (groupCreatedFrom) linked.push(kept.find(k => k.contract.id === groupCreatedFrom)?.contract)
        const seen = new Set()
        for (const c of linked.filter(Boolean)) {
          if (seen.has(c.id)) continue
          seen.add(c.id)
          await invoke('add_document', { document: { name: doc.name || title, type: 'Dodatek k NS', subject: contractSubject(c, assets) || 'Neznámá firma',
            ext: doc.ext || 'pdf', relatedId: doc.relatedId, relatedType: 'file', contractLinkId: c.id, contractLinkType: 'contract' }, user: currentUser })
        }
      }

      // 7) Záznam do historie nájemní smlouvy
      const changes = {
        freq: base.paymentFrequency || 'Měsíčně',
        groupCreated: !!groupCreatedFrom,
        before,
        after: after.map(x => ({ ...snap(x.contract, x.values, x.kind === 'added' ? added.find(ad => ad.asset.id === x.contract.assetId)?.asset : assetOf(x.contract)), kind: x.kind, ...(x.from ? { from: x.from } : {}) })),
        removed: removed.map(c => c.id),
        added: addedIds,
        changed: changedIds,
        docName: doc?.name || '',
      }
      await invoke('add_group_amendment', { amendment: {
        id: '', groupLabel, tenantId: base.tenantId, number: num, signedDate: signedDate || '', effectiveFrom: effCz,
        cauceBefore, cauceAfter: target, changes: JSON.stringify(changes), note: (note || '').trim(),
      }, user: currentUser })

      const [fc, fa, fl, fd, fcs, fg] = await Promise.all([invoke('get_contracts'), invoke('get_assets'), invoke('get_logs'), invoke('get_documents'),
        invoke('get_cauce_settlements').catch(() => null), invoke('get_group_amendments').catch(() => null)])
      if (fc) setContracts(fc)
      if (fa) setAssets(fa)
      if (fl) setLogs(fl)
      if (fd) setDocuments(fd)
      if (Array.isArray(fcs)) setCauceSettlements(fcs)
      if (Array.isArray(fg)) setGroupAmendments(fg)
      return true
    } catch (err) {
      console.error('applyGroupAmendment error:', err)
      showToast(`Dodatek se nepodařilo dokončit (${String(err)}). Zkontroluj Smlouvy, případně obnov zálohu.`)
      try {
        const [fc, fg] = await Promise.all([invoke('get_contracts'), invoke('get_group_amendments').catch(() => null)])
        if (fc) setContracts(fc)
        if (Array.isArray(fg)) setGroupAmendments(fg)
      } catch { /* ignore */ }
      return false
    }
  }

  // Úprava záznamu dodatku (číslo, podpis, poznámka) a smazání záznamu – smlouvy ani dodatky prostorů se nemění
  const updateGroupAmendment = async (g) => {
    if (guardWrite()) return null
    try {
      const saved = await invoke('update_group_amendment', { amendment: g, user: currentUser })
      if (saved) setGroupAmendments(prev => prev.map(x => x.id === saved.id ? saved : x))
      return saved
    } catch (err) { console.error('updateGroupAmendment error:', err); showToast('Záznam dodatku se nepodařilo uložit.'); return null }
  }
  const deleteGroupAmendment = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_group_amendment', { id, user: currentUser })
      setGroupAmendments(prev => prev.filter(x => x.id !== id))
    } catch (err) { console.error('deleteGroupAmendment error:', err); showToast('Záznam dodatku se nepodařilo smazat.') }
  }

  // ─────────────────────────────────────────
  // PLATBY
  // ─────────────────────────────────────────
  const addPayment = async (p) => {
    if (guardWrite()) return
    try {
      const result = await invoke('add_payment', { payment: p, user: currentUser })
      if (result) {
        notePaid(p.contractId)
        setPayments(prev => [...prev, result])
        return result.id
      }
    } catch (err) {
      console.error('addPayment error:', err)
    }
  }

  const updatePayment = (id, updates) => setPayments(prev => prev.map(p => p.id === id ? { ...p, ...updates } : p))

  const updatePaymentAmount = async (id, amount, agreed, date) => {
    if (guardWrite()) return
    // Optimistic update ihned
    setPayments(prev => prev.map(p => p.id === id ? { ...p, amount, agreed: !!agreed, ...(date != null ? { date } : {}) } : p))
    try {
      await invoke('update_payment_amount', { id, amount, agreed: !!agreed, date: date || null, user: currentUser })
    } catch (err) {
      console.error('updatePaymentAmount error:', err)
      // Rollback při chybě
      try {
        const fresh = await invoke('get_payments')
        if (fresh) setPayments(fresh)
      } catch { /* ignore */ }
    }
  }

  // Zrušení plateb – VŽDY přes tuto funkci: nejdřív potvrzovací okno s popisem platby, až po potvrzení se smaže.
  // opts.confirm = false jen tam, kde se už potvrzovalo jinde (např. roční platba v detailu smlouvy).
  const MONTHS_PAY = ['leden','únor','březen','duben','květen','červen','červenec','srpen','září','říjen','listopad','prosinec']
  const removePayments = async (list, opts = {}) => {
    const items = (list || []).filter(Boolean)
    if (!items.length || guardWrite()) return
    const doRemove = async () => {
      for (const p of items) await deletePayment(p.id)
      showToast(items.length > 1 ? `Platba zrušena (${items.length} měs.)` : 'Platba zrušena', 'success')
    }
    if (opts.confirm === false) return doRemove()
    const p0 = items[0]
    const total = items.reduce((s, p) => s + (Number(p.amount) || 0), 0)
    const mLabel = (k) => { const [y, m] = String(k || '').split('-').map(Number); return MONTHS_PAY[m] ? `${MONTHS_PAY[m]} ${y}` : k }
    const months = [...items].sort((a, b) => { const [ay, am] = a.month.split('-').map(Number), [by, bm] = b.month.split('-').map(Number); return ay * 12 + am - (by * 12 + bm) })
    const period = items.length > 1 ? `${mLabel(months[0].month)} – ${mLabel(months[months.length - 1].month)}` : mLabel(p0.month)
    let who = ''
    if (p0.groupLabel && (!p0.contractId || String(p0.contractId).startsWith('group:'))) who = `skupina „${p0.groupLabel}“`
    else {
      const c = contracts.find(x => x.id === p0.contractId)
      const unit = c && assets.find(a => a.id === c.assetId)?.unit
      const tenant = c && tenants.find(t => t.id === c.tenantId)?.name
      who = [unit, tenant].filter(Boolean).join(' – ')
    }
    confirmAction({
      title: 'Zrušit platbu?',
      text: `${p0.paymentType === 'deposit' ? 'Zálohy' : 'Nájem'} za ${period}: ${Math.round(total).toLocaleString('cs-CZ')} Kč${p0.date ? ` (uhrazeno ${p0.date})` : ''}${who ? ` · ${who}` : ''}. Platba se smaže.`,
      okLabel: 'Zrušit platbu', danger: true,
      onOk: doRemove,
    })
  }

  const deletePayment = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_payment', { id, user: currentUser })
      setPayments(prev => prev.filter(p => p.id !== id))
    } catch (err) {
      console.error('deletePayment error:', err)
      // State se NEaktualizuje pokud DB operace selhala — platba zůstane viditelná
    }
  }

  // ─────────────────────────────────────────
  // KAUCE, POZNÁMKY K DLUŽNÍKŮM, STAVY MĚŘIDEL
  // ─────────────────────────────────────────
  const saveCauceSettlement = async (settlement) => {
    if (guardWrite()) return null
    try {
      const saved = await invoke('save_cauce_settlement', { settlement, user: currentUser })
      if (saved) setCauceSettlements(prev => [...prev.filter(x => x.contractId !== saved.contractId), saved])
      return saved
    } catch (err) { console.error('saveCauceSettlement error:', err); showToast('Vypořádání kauce se nepodařilo uložit.'); return null }
  }
  const deleteCauceSettlement = async (contractId) => {
    if (guardWrite()) return
    try {
      await invoke('delete_cauce_settlement', { contractId, user: currentUser })
      setCauceSettlements(prev => prev.filter(x => x.contractId !== contractId))
    } catch (err) { console.error('deleteCauceSettlement error:', err) }
  }
  const saveDebtNote = async (note) => {
    if (guardWrite()) return null
    try {
      const saved = await invoke('save_debt_note', { note, user: currentUser })
      if (saved) setDebtNotes(prev => [...prev.filter(x => !(x.tenantId === saved.tenantId && x.firm === saved.firm)), saved])
      return saved
    } catch (err) { console.error('saveDebtNote error:', err); showToast('Poznámku se nepodařilo uložit.'); return null }
  }
  const deleteDebtNote = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_debt_note', { id, user: currentUser })
      setDebtNotes(prev => prev.filter(x => x.id !== id))
    } catch (err) { console.error('deleteDebtNote error:', err) }
  }
  // ─── Poznámky ke smlouvám / nájemcům (entityType 'contract' | 'tenant'), nejnovější první ───
  const addNote = async (entityType, entityId, text) => {
    if (guardWrite() || !text.trim()) return null
    try {
      const saved = await invoke('add_note', { note: { id: '', entityType, entityId, text: text.trim() }, user: currentUser })
      if (saved) setNotes(prev => [saved, ...prev])
      return saved
    } catch (err) { console.error('addNote error:', err); showToast('Poznámku se nepodařilo uložit.'); return null }
  }
  const updateNote = async (id, text) => {
    if (guardWrite() || !text.trim()) return null
    try {
      const saved = await invoke('update_note', { id, text: text.trim(), user: currentUser })
      if (saved) setNotes(prev => prev.map(x => x.id === id ? saved : x))
      return saved
    } catch (err) { console.error('updateNote error:', err); showToast('Poznámku se nepodařilo uložit.'); return null }
  }
  const deleteNote = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_note', { id, user: currentUser })
      setNotes(prev => prev.filter(x => x.id !== id))
    } catch (err) { console.error('deleteNote error:', err); showToast('Poznámku se nepodařilo smazat.') }
  }
  // ─── Sekce poznámek (parentType 'firm' | 'object' | 'section') ───
  const addNoteSection = async (parentType, parentId, name) => {
    if (guardWrite() || !name.trim()) return null
    try {
      const saved = await invoke('add_note_section', { section: { id: '', parentType, parentId, name: name.trim() }, user: currentUser })
      if (saved) setNoteSections(prev => [...prev, saved])
      return saved
    } catch (err) { console.error('addNoteSection error:', err); showToast(String(err?.message || err || 'Sekci se nepodařilo založit.')); return null }
  }
  const renameNoteSection = async (id, name) => {
    if (guardWrite() || !name.trim()) return false
    try {
      await invoke('rename_note_section', { id, name: name.trim(), user: currentUser })
      setNoteSections(prev => prev.map(x => x.id === id ? { ...x, name: name.trim() } : x))
      return true
    } catch (err) { console.error('renameNoteSection error:', err); showToast('Sekci se nepodařilo přejmenovat.'); return false }
  }
  const deleteNoteSection = async (id) => {
    if (guardWrite()) return false
    try {
      const ids = await invoke('delete_note_section', { id, user: currentUser })
      const gone = new Set(Array.isArray(ids) ? ids : [id])
      setNoteSections(prev => prev.filter(x => !gone.has(x.id)))
      setNotes(prev => prev.filter(n => !(n.entityType === 'section' && gone.has(n.entityId))))
      return true
    } catch (err) { console.error('deleteNoteSection error:', err); showToast('Sekci se nepodařilo smazat.'); return false }
  }
  // ─── Ruční pořadí smluv (sdílí Smlouvy a Platby; Pavel jen čte) ───
  const saveContractOrder = (order) => {
    setContractOrder(order)
    try { localStorage.setItem('rf_contract_order', JSON.stringify(order)) } catch { /* ignore */ }
    if (isReadOnly) return
    invoke('set_pref', { key: 'contract_order', value: JSON.stringify(order) }).catch(err => console.error('saveContractOrder error:', err))
  }

  // ─── Půdorysy (shapes = JSON text, ID patra generuje Rust) ───
  const saveFloorPlan = async (plan) => {
    if (guardWrite()) return null
    try {
      const saved = await invoke('save_floor_plan', { plan, user: currentUser })
      if (saved) setFloorPlans(prev => [...prev.filter(x => x.id !== saved.id), saved])
      return saved
    } catch (err) { console.error('saveFloorPlan error:', err); showToast('Půdorys se nepodařilo uložit: ' + err); return null }
  }
  const deleteFloorPlan = async (id) => {
    if (guardWrite()) return false
    try {
      await invoke('delete_floor_plan', { id, user: currentUser })
      setFloorPlans(prev => prev.filter(x => x.id !== id))
      return true
    } catch (err) { console.error('deleteFloorPlan error:', err); showToast('Půdorys se nepodařilo smazat: ' + err); return false }
  }
  const addMeterReading = async (reading) => {
    if (guardWrite()) return null
    try {
      const saved = await invoke('add_meter_reading', { reading, user: currentUser })
      if (saved) setMeterReadings(prev => [...prev, saved])
      return saved
    } catch (err) { console.error('addMeterReading error:', err); showToast('Stav měřidel se nepodařilo uložit.'); return null }
  }
  const updateMeterReading = async (reading) => {
    if (guardWrite()) return null
    try {
      const saved = await invoke('update_meter_reading', { reading, user: currentUser })
      if (saved) setMeterReadings(prev => prev.map(x => x.id === saved.id ? saved : x))
      return saved
    } catch (err) { console.error('updateMeterReading error:', err); showToast('Stav měřidel se nepodařilo uložit: ' + err); return null }
  }
  const deleteMeterReading = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_meter_reading', { id, user: currentUser })
      setMeterReadings(prev => prev.filter(x => x.id !== id))
    } catch (err) { console.error('deleteMeterReading error:', err) }
  }

  // ─────────────────────────────────────────
  // KANBAN ÚKOLY
  // ─────────────────────────────────────────
  const addTask = async (t) => {
    if (guardWrite()) return
    try {
      const result = await invoke('add_task', { task: t, user: currentUser })
      if (result) {
        setTasks(prev => [...prev, result])
        return result.id
      }
    } catch (err) {
      console.error('addTask error:', err)
    }
  }

  const updateTask = async (id, updates) => {
    if (guardWrite()) return
    try {
      const existing = tasks.find(x => x.id === id) || {}
      const updated = { ...existing, ...updates }
      await invoke('update_task', { id, task: updated, user: currentUser })
      setTasks(prev => prev.map(x => x.id === id ? updated : x))
    } catch (err) {
      setTasks(prev => prev.map(x => x.id === id ? { ...x, ...updates } : x))
    }
  }

  const deleteTask = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_task', { id, user: currentUser })
      setTasks(prev => prev.filter(t => t.id !== id))
      const [freshTrash, freshLogs] = await Promise.all([invoke('get_trash'), invoke('get_logs')])
      if (freshTrash) setTrash(freshTrash)
      if (freshLogs) setLogs(freshLogs)
    } catch (err) {
      console.error('deleteTask error:', err)
    }
  }

  // ─────────────────────────────────────────
  // REVIZE
  // ─────────────────────────────────────────
  const addRevision = async (r) => {
    if (guardWrite()) return
    try {
      const result = await invoke('add_revision', { revision: r, user: currentUser })
      if (result) {
        setRevisions(prev => [...prev, result])
        return result.id
      }
    } catch (err) {
      console.error('addRevision error:', err)
    }
  }

  const updateRevision = async (id, updates) => {
    if (guardWrite()) return
    try {
      const existing = revisions.find(x => x.id === id) || {}
      const updated = { ...existing, ...updates }
      await invoke('update_revision', { id, revision: updated })
      setRevisions(prev => prev.map(x => x.id === id ? updated : x))
    } catch (err) {
      setRevisions(prev => prev.map(x => x.id === id ? { ...x, ...updates } : x))
    }
  }

  const deleteRevision = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_revision', { id, user: currentUser })
      setRevisions(prev => prev.filter(r => r.id !== id))
      const [freshTrash, freshLogs] = await Promise.all([invoke('get_trash'), invoke('get_logs')])
      if (freshTrash) setTrash(freshTrash)
      if (freshLogs) setLogs(freshLogs)
    } catch (err) {
      console.error('deleteRevision error:', err)
    }
  }

  // ─────────────────────────────────────────
  // DOKUMENTY
  // ─────────────────────────────────────────
  const addDocument = async (d) => {
    if (guardWrite()) return
    try {
      const result = await invoke('add_document', { document: d, user: currentUser })
      if (result) {
        setDocuments(prev => [...prev, result])
        return result.id
      }
    } catch (err) {
      console.error('addDocument error:', err)
    }
  }

  const updateDocument = async (d) => {
    if (guardWrite()) return null
    try {
      const saved = await invoke('update_document', { document: d, user: currentUser })
      if (saved) setDocuments(prev => prev.map(x => x.id === saved.id ? { ...x, ...saved } : x))
      return saved
    } catch (err) { console.error('updateDocument error:', err); showToast('Dokument se nepodařilo uložit: ' + err); return null }
  }
  const deleteDocument = async (id) => {
    if (guardWrite()) return
    try {
      await invoke('delete_document', { id, user: currentUser })
      setDocuments(prev => prev.filter(d => d.id !== id))
      const [freshTrash, freshLogs] = await Promise.all([invoke('get_trash'), invoke('get_logs')])
      if (freshTrash) setTrash(freshTrash)
      if (freshLogs) setLogs(freshLogs)
    } catch (err) {
      console.error('deleteDocument error:', err)
    }
  }

  // ─────────────────────────────────────────
  // KOŠ
  // ─────────────────────────────────────────
  const restoreFromTrash = async (trashId) => {
    if (guardWrite()) return
    const trashedItem = trash.find(t => t.trashId === trashId || t.trash_id === trashId)
    try {
      await invoke('restore_from_trash', { trashId, user: currentUser })
      setTrash(prev => prev.filter(t => (t.trashId || t.trash_id) !== trashId))
      // Reload příslušné kolekce
      if (trashedItem) {
        const type = trashedItem.type || trashedItem.item_type
        switch(type) {
          case 'tenant': invoke('get_tenants').then(r => r && setTenants(r)); break
          case 'asset':  invoke('get_assets').then(r => r && setAssets(r)); break
          case 'contract': invoke('get_contracts').then(r => r && setContracts(r)); break
          case 'task':   invoke('get_tasks').then(r => r && setTasks(r)); break
          case 'revision': invoke('get_revisions').then(r => r && setRevisions(r)); break
          case 'document': invoke('get_documents').then(r => r && setDocuments(r)); break
        }
      }
    } catch (err) {
      // Fallback
      if (trashedItem) {
        const type = trashedItem.type
        switch(type) {
          case 'tenant': setTenants(prev => [...prev, trashedItem.item]); break
          case 'asset': setAssets(prev => [...prev, trashedItem.item]); break
          case 'contract': setContracts(prev => [...prev, trashedItem.item]); break
          case 'task': setTasks(prev => [...prev, trashedItem.item]); break
          case 'revision': setRevisions(prev => [...prev, trashedItem.item]); break
          case 'document': setDocuments(prev => [...prev, trashedItem.item]); break
        }
        setTrash(prev => prev.filter(t => t.trashId !== trashId))
      }
    }
  }

  const permanentDelete = async (trashId) => {
    if (guardWrite()) return
    try {
      await invoke('permanent_delete', { trashId })
    } catch (err) { /* ignore */ }
    setTrash(prev => prev.filter(t => (t.trashId || t.trash_id) !== trashId))
  }

  const emptyTrash = async () => {
    if (guardWrite()) return
    try {
      await invoke('empty_trash')
    } catch (err) { /* ignore */ }
    setTrash([])
  }

  // ─────────────────────────────────────────
  // PROVOZNÍ NÁKLADY
  // ─────────────────────────────────────────
  const addOperationalCost = async (oc) => {
    if (guardWrite()) return
    const result = await invoke('add_operational_cost', { cost: oc, user: currentUser })
    if (!result) throw new Error('add_operational_cost vrátilo null')
    setOperationalCosts(prev => [result, ...prev])
    const freshLogs = await invoke('get_logs')
    if (freshLogs) setLogs(freshLogs)
    return result
  }

  const updateOperationalCost = async (id, oc) => {
    if (guardWrite()) return
    await invoke('update_operational_cost', { id, cost: oc, user: currentUser })
    setOperationalCosts(prev => prev.map(c => c.id === id ? { ...c, ...oc, id } : c))
  }

  const deleteOperationalCost = async (id) => {
    if (guardWrite()) return
    await invoke('delete_operational_cost', { id, user: currentUser })
    setOperationalCosts(prev => prev.filter(c => c.id !== id))
  }

  // ─────────────────────────────────────────
  // CONTRACT AMENDMENTS
  // ─────────────────────────────────────────
  const addAmendment = async (amendment) => {
    if (guardWrite()) return
    const result = await invoke('add_amendment', { amendment, user: currentUser })
    // Přidej amendment k příslušné smlouvě v state
    setContracts(prev => prev.map(c =>
      c.id === amendment.contractId
        ? { ...c, ...(result?.termTo ? { end: result.termTo } : {}), amendments: [...(c.amendments || []), result].sort((a, b) => compareEffectiveFrom(a.effectiveFrom, b.effectiveFrom)) }
        : c
    ))
    return result
  }

  // Úprava dodatku; prodloužení (termTo) přepíše konec smlouvy – stejně jako Rust (apply_amendment_term)
  const updateAmendment = async (amendment) => {
    if (guardWrite()) return null
    try {
      const result = await invoke('update_amendment', { amendment, user: currentUser })
      setContracts(prev => prev.map(c =>
        c.id === amendment.contractId
          ? { ...c, ...(result?.termTo ? { end: result.termTo } : {}), amendments: (c.amendments || []).map(a => a.id === result.id ? result : a).sort((a, b) => compareEffectiveFrom(a.effectiveFrom, b.effectiveFrom)) }
          : c
      ))
      return result
    } catch (err) { console.error('updateAmendment error:', err); showToast('Dodatek se nepodařilo uložit: ' + err); return null }
  }

  const deleteAmendment = async (amendmentId, contractId) => {
    if (guardWrite()) return
    await invoke('delete_amendment', { id: amendmentId, user: currentUser })
    setContracts(prev => prev.map(c =>
      c.id === contractId
        ? { ...c, amendments: (c.amendments || []).filter(a => a.id !== amendmentId) }
        : c
    ))
  }

  // Helper: porovná dvě CZ data "D. M. RRRR" → number pro sort
  const compareEffectiveFrom = (a, b) => {
    const parse = (s) => {
      if (!s) return 0
      const parts = s.split('.').map(p => p.trim())
      if (parts.length === 3) return new Date(parseInt(parts[2]), parseInt(parts[1]) - 1, parseInt(parts[0])).getTime()
      return 0
    }
    return parse(a) - parse(b)
  }

  // ─────────────────────────────────────────
  // ─────────────────────────────────────────
  // SUBJECTS — odvozené hodnoty
  // ─────────────────────────────────────────
  const subjects = subjectData.map(s => s.name)
  const residentialSubjects = subjectData.filter(s => s.assetType === 'residential').map(s => s.name)
  // Firmy (pronajímatelé) v pořadí z DB: { name, short, color, sections: [názvy subjektů] }
  const firms = []
  subjectData.forEach(s => {
    const name = firmOf(s.name)
    let f = firms.find(x => x.name === name)
    if (!f) {
      f = { name, short: s.shortName || name.split(' ').map(w => w[0]).join('').slice(0, 3).toUpperCase(), color: s.color || 'slate', isVatPayer: s.isVatPayer, sections: [] }
      firms.push(f)
    }
    f.sections.push(s.name)
  })
  const getFirm = (subjectName) => firms.find(f => f.name === firmOf(subjectName)) || null
  // Název skupiny smluv nesmí být sdílený mezi firmami (skupinové platby se párují jen podle názvu).
  // Vrací název cizí firmy, která skupinu už používá, jinak null. (Stejnou kontrolu dělá i Rust.)
  const groupLabelConflict = (groupLabel, assetId, billingSubject, selfId) => {
    const label = (groupLabel || '').trim()
    if (!label) return null
    const myFirm = firmOf(contractSubject({ assetId, billingSubject }, assets))
    const other = contracts.find(c => c.id !== selfId && (c.groupLabel || '').trim() === label && firmOf(contractSubject(c, assets)) !== myFirm)
    return other ? firmOf(contractSubject(other, assets)) : null
  }
  const subjectGroups = firms.map(f => f.name).filter(n => n !== 'Ostatní')
  // Skupiny pronajímatelů pro selector billing_subject (párovat VŽDY přes firmOf(x) === val)
  const billingGroups = subjectGroups.map(g => {
    const rep = subjectData.find(s => firmOf(s.name) === g)
    return { val: g, label: g, sub: rep?.isVatPayer ? 'Plátce DPH (21\u00a0%)' : 'Neplátce DPH', isVatPayer: rep?.isVatPayer ?? true }
  })
  // Parkovací billing options (pro selector u parking assetů)
  const _parkSubs = subjectData.filter(s => s.assetType === 'parking')
  const parkingBillingOptions = [
    { val: '', label: _parkSubs.find(s => s.isVatPayer)?.name || '', sub: 'Plátce DPH' },
    { val: _parkSubs.find(s => !s.isVatPayer)?.name || '', label: _parkSubs.find(s => !s.isVatPayer)?.name || '', sub: 'Neplátce DPH' },
  ]
  // Reklamní billing options (pro selector u ads assetů)
  const _adsSubs = subjectData.filter(s => s.assetType === 'ads')
  const adsBillingOptions = [
    { val: '', label: _adsSubs.find(s => s.isVatPayer)?.name || '', sub: 'Plátce DPH' },
    { val: _adsSubs.find(s => !s.isVatPayer)?.name || '', label: _adsSubs.find(s => !s.isVatPayer)?.name || '', sub: 'Neplátce DPH' },
  ]

  // CONTEXT VALUE
  // ─────────────────────────────────────────
  const value = {
    // Data
    isReadOnly, theme, setTheme,
    tenants, setTenants,
    assets, setAssets,
    contracts, setContracts,
    payments, setPayments,
    tasks, setTasks,
    revisions, setRevisions,
    documents, setDocuments,
    trash,
    logs,
    operationalCosts,
    // Subjects (načtené z DB — bez hardcoded názvů v JS)
    subjects,
    residentialSubjects,
    subjectGroups,
    subjectData,
    firms,
    getFirm,
    groupLabelConflict,
    billingGroups,
    parkingBillingOptions,
    adsBillingOptions,
    mainObjects,
    objectFirms, manageSubjects, reloadAll,
    navSelection, setNavSelection,
    // State
    loading,
    currentUser, setCurrentUser,
    // Toast notifikace
    showToast,
    // Computed
    unreadCount, urgentContracts,
    // CRUD – Nájemníci
    addTenant, updateTenant, deleteTenant, archiveTenant,
    // CRUD – Předměty
    addAsset, updateAsset, moveAsset, deleteAsset, archiveAsset,
    // CRUD – Smlouvy
    addContract, updateContract, deleteContract, archiveContract, renewContracts, changeTenant,
    // CRUD – Platby
    addPayment, updatePayment, updatePaymentAmount, deletePayment, removePayments, confirmAction,
    cauceSettlements, saveCauceSettlement, deleteCauceSettlement, debtNotes, saveDebtNote, deleteDebtNote, notes, addNote, updateNote, deleteNote, groupAmendments, applyGroupAmendment, updateGroupAmendment, deleteGroupAmendment, noteSections, addNoteSection, renameNoteSection, deleteNoteSection,
    meterReadings, addMeterReading, updateMeterReading, deleteMeterReading,
    floorPlans, saveFloorPlan, deleteFloorPlan,
    contractOrder, saveContractOrder,
    autoEnded: autoEnd.list, undoAutoEnd, acknowledgeAutoEnded,
    // CRUD – Kanban
    addTask, updateTask, deleteTask,
    // CRUD – Revize
    addRevision, updateRevision, deleteRevision,
    // CRUD – Dokumenty
    addDocument, updateDocument, deleteDocument,
    // CRUD – Provozní náklady
    addOperationalCost, updateOperationalCost, deleteOperationalCost,
    // CRUD – Dodatky smluv (změny nájemného/záloh)
    addAmendment, updateAmendment, deleteAmendment,
    // Koš
    restoreFromTrash, permanentDelete, emptyTrash,
    // Zálohy + Nastavení
    createBackup: async () => {
      try { return await invoke('create_backup') } catch (e) { console.error(e) }
    },
    searchLogs: async (terms) => {
      try { return await invoke('search_logs', { terms, limit: 300 }) } catch (e) { console.error(e); return [] }
    },
    getBackupInfo: async () => {
      try { return await invoke('get_backup_info') } catch (e) { return { lastBackup: '—', backupCount: 0, gdrivePath: '' } }
    },
    saveSettings: async (settings) => {
      try { await invoke('save_settings', { settings }) } catch (e) { console.error(e) }
    },
    getSettings: async () => {
      try { return await invoke('get_settings') } catch (e) { return {} }
    },
  }

  // Toast barvy dle typu
  const TOAST_STYLES = {
    error:   { bg: 'var(--tone-red-soft)', border: 'var(--tone-red-border)', color: 'var(--tone-red-text)', icon: '⚠️' },
    warning: { bg: 'var(--tone-amber-soft)', border: 'var(--tone-amber-border)', color: 'var(--tone-amber-text)', icon: '⚠️' },
    success: { bg: 'var(--tone-green-soft)', border: 'var(--tone-green-border)', color: 'var(--tone-green-text)', icon: '✓' },
    info:    { bg: 'var(--tone-blue-soft)', border: 'var(--tone-blue-border)', color: 'var(--tone-blue-text)', icon: 'ℹ️' },
  }

  return (
    <AppContext.Provider value={value}>
      <>
        {(loading || splashOut) && isTauri ? (<>
          {!loading && children}
          <div className={!loading ? 'rf-splash-out' : undefined} style={{
            position: 'fixed', inset: 0,
            background: 'linear-gradient(155deg,#0A3D2B 0%,#12654A 40%,#1A8A62 72%,#0E5540 100%)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            zIndex: 9999, overflow: 'hidden'
          }}>
            {/* Pearl overlay – stejný jako sidebar */}
            <div style={{
              position: 'absolute', inset: 0, pointerEvents: 'none',
              background: 'radial-gradient(ellipse 140% 60% at 35% 15%, rgba(160,255,210,0.11) 0%, rgba(120,220,180,0.06) 40%, transparent 70%)'
            }} />
            {/* Logo */}
            <div style={{ position: 'relative', textAlign: 'center', marginBottom: 40 }}>
              <div style={{
                width: 72, height: 72, borderRadius: 20,
                background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(158,255,212,0.25)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 32, margin: '0 auto 20px', backdropFilter: 'blur(8px)'
              }}>🏢</div>
              <div style={{ fontSize: 36, fontWeight: 800, color: '#fff', letterSpacing: '-1.5px', lineHeight: 1 }}>
                Rent<span style={{ color: '#9EFFD4' }}>Flow</span>
              </div>
              <div style={{ fontSize: 13, color: 'rgba(180,255,220,0.6)', marginTop: 6, fontWeight: 500 }}>
                Správa nemovitostí
              </div>
            </div>
            {/* Progress bar */}
            <div style={{ width: 220, height: 3, background: 'rgba(255,255,255,0.12)', borderRadius: 2, overflow: 'hidden', marginBottom: 16 }}>
              <div style={{
                height: '100%', background: 'linear-gradient(90deg, #4ade80, #9EFFD4)', borderRadius: 2,
                animation: 'loadbar 1.4s ease-in-out infinite',
              }} />
            </div>
            {/* Stavový text */}
            <div style={{ fontSize: 12, color: 'rgba(180,255,220,0.65)', fontWeight: 500, letterSpacing: '0.02em' }}>
              {splashStatus}
            </div>
            <style>{`
              @keyframes loadbar {
                0% { width: 0%; margin-left: 0; }
                50% { width: 65%; margin-left: 10%; }
                100% { width: 0%; margin-left: 100%; }
              }
            `}</style>
          </div>
        </>) : children}

        {/* TOAST NOTIFIKACE — viditelný vždy */}
        {toast && (() => {
          const s = TOAST_STYLES[toast.type] || TOAST_STYLES.error
          return (
            <div
              key={toast.id}
              role="alert"
              onClick={() => setToast(null)}
              style={{
                position: 'fixed', bottom: 24, right: 24, zIndex: 99999, overflow: 'hidden',
                background: s.bg, border: `1px solid ${s.border}`, color: s.color,
                borderRadius: 12, padding: '12px 16px 12px 14px',
                fontSize: 13, fontWeight: 600, maxWidth: 380, minWidth: 220,
                boxShadow: '0 8px 24px rgba(0,0,0,0.13)',
                animation: 'rfToastIn 0.32s cubic-bezier(0.2, 0.9, 0.3, 1.15)',
                cursor: 'pointer', userSelect: 'none',
                display: 'flex', alignItems: 'flex-start', gap: 10,
              }}
            >
              <span style={{ flexShrink: 0, fontSize: 15 }}>{s.icon}</span>
              <span style={{ flex: 1, lineHeight: 1.45 }}>{toast.message}</span>
              <span style={{ flexShrink: 0, fontSize: 16, opacity: 0.5, marginLeft: 4 }}>×</span>
              {/* Odpočet do zmizení (4,5 s jako časovač showToast) */}
              <span aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, background: s.color, opacity: 0.35, transformOrigin: 'left', animation: 'rfToastBar 4.5s linear forwards' }} />
            </div>
          )
        })()}
        {/* SPOLEČNÉ POTVRZOVACÍ OKNO */}
        {confirmReq && (
          <ConfirmDialog title={confirmReq.title} text={confirmReq.text} danger={!!confirmReq.danger} okLabel={confirmReq.okLabel || 'Potvrdit'}
            onOk={() => { const fn = confirmReq.onOk; fn && fn() }} onClose={() => setConfirmReq(null)} />
        )}
      </>
    </AppContext.Provider>
  )
}

export const useApp = () => {
  const context = useContext(AppContext)
  if (!context) throw new Error('useApp musí být použit uvnitř AppProvider')
  return context
}
