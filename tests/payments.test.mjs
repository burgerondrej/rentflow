// Automatické testy výpočtů plateb (src/utils.js) – spustit: npm test
// Scénáře nad vymyšlenými daty (žádná DB). „Dnešek“ je pevně 16. 10. 2026 (mock Date), aby výsledky nezávisely na dni spuštění.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'

mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 16, 12, 0, 0) })
const u = await import('../src/utils.js')

const fmt = (d) => d ? `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()}` : null
const base = { status: 'active', paymentFrequency: 'Měsíčně', rent: 0, parking: 0, flatFee: 0, deposit: 0, depositWater: 0, amendments: [] }
const flat = { ...base, id: 'c-flat', assetId: 'a-flat', tenantId: 't1', start: '1. 1. 2026', end: '', rent: 10000, deposit: 3000, dueDay: u.DUE_PREPAID }
const office = { ...base, id: 'c-off', assetId: 'a-off', tenantId: 't2', start: '1. 1. 2026', end: '', rent: 20000, dueDay: '15. den v měsíci' }
const assets = [
  { id: 'a-flat', type: 'residential', unit: 'Byt 1', subject: 'FIRMA A – Byty' },
  { id: 'a-off', type: 'commercial', unit: 'Kancelář', subject: 'FIRMA A – Komerční prostory' },
  { id: 'a-p1', type: 'parking', unit: 'Stání 1', subject: 'FIRMA B – Parkování' },
  { id: 'a-p2', type: 'parking', unit: 'Stání 2', subject: 'FIRMA B – Parkování' },
  { id: 'a-ad', type: 'ads', unit: 'Billboard', subject: 'FIRMA B – Reklama' },
]
const pay = (contractId, y, m, amount, extra = {}) => ({ id: `p-${contractId}-${y}-${m}-${extra.paymentType || 'rent'}`, contractId, month: `${y}-${m}`, amount, paymentType: 'rent', date: '1. 1. 2026', agreed: false, ...extra })

// ── Splatnost ──
test('splatnost: 15. den v měsíci = týž měsíc', () => {
  assert.equal(fmt(u.dueDateFor(office, 2026, 9)), '15. 10. 2026')
})
test('splatnost: platba předem = 15. předchozího měsíce (i přes rok)', () => {
  assert.equal(fmt(u.dueDateFor(flat, 2026, 9)), '15. 9. 2026')
  assert.equal(fmt(u.dueDateFor(flat, 2026, 0)), '15. 12. 2025')
  assert.equal(fmt(u.dueDateFor({ ...flat, dueDay: '31. den předchozího měsíce' }, 2026, 2)), '28. 2. 2026')
})
test('splatnost: roční „31. 3.“ v platebním okně', () => {
  const y = { ...office, paymentFrequency: 'Ročně', dueDay: '31. 3.' }
  assert.equal(fmt(u.dueDateFor(y, 2026, 9)), '31. 3. 2026')
})
test('splatnost: „Dle vystavené faktury“ se neurčuje', () => {
  assert.equal(u.dueDateFor({ ...office, dueDay: 'Dle vystavené faktury' }, 2026, 9), null)
})
test('dny po splatnosti (dnes 16. 10. 2026)', () => {
  assert.equal(u.overdueDays(flat, 2026, 9), 31)
  assert.equal(u.overdueDays(flat, 2026, 10), 1)
  assert.equal(u.overdueDays(office, 2026, 9), 1)
  assert.equal(u.overdueDays(office, 2026, 10), 0)
})

// ── Předpis ──
test('předpis: začátek uprostřed měsíce = poměrně podle dní', () => {
  const c = { ...office, start: '16. 10. 2026', rent: 3100 }
  assert.equal(u.getMonthRent(c, 2026, 9), 1600)
  assert.equal(u.getMonthRent(c, 2026, 10), 3100)
  assert.equal(u.getMonthRent(c, 2026, 8), 0)
})
test('předpis: paušál se nekrátí', () => {
  const c = { ...office, start: '16. 10. 2026', rent: 3100, flatFee: 500 }
  assert.equal(u.getMonthRent(c, 2026, 9), 2100)
})
test('zálohy: prodloužení TÉHOŽ nájemce uprostřed měsíce = jen jednou', () => {
  const old = { ...flat, id: 'old', end: '15. 10. 2026', status: 'archived' }
  const nw = { ...flat, id: 'new', start: '16. 10. 2026' }
  assert.equal(u.getMonthDeposits(old, 2026, 9, [old, nw]).deposit, 3000)
  assert.equal(u.getMonthDeposits(nw, 2026, 9, [old, nw]).deposit, 0)
  assert.equal(u.getMonthDeposits(nw, 2026, 10, [old, nw]).deposit, 3000)
})
test('zálohy: předávka JINÉMU nájemci uprostřed měsíce = platí oba', () => {
  const old = { ...flat, id: 'old', end: '15. 10. 2026', status: 'archived' }
  const nw = { ...flat, id: 'new', tenantId: 't9', start: '16. 10. 2026' }
  assert.equal(u.getMonthDeposits(nw, 2026, 9, [old, nw]).deposit, 3000)
})

// ── Stav měsíce ──
test('stav: byt – nájem zaplacen, zálohy ne = částečně', () => {
  const ctx = { payments: [pay('c-flat', 2026, 9, 10000)], contracts: [flat], assets }
  const s = u.contractMonthStatus(flat, 2026, 9, ctx)
  assert.equal(s.rent.status, 'paid')
  assert.equal(s.deposit.status, 'unpaid')
  assert.equal(s.status, 'partial')
  assert.equal(s.complete, false)
})
test('stav: odsouhlaseno (agreed) = uhrazeno bez ohledu na výši', () => {
  const ctx = { payments: [pay('c-off', 2026, 9, 1, { agreed: true })], contracts: [office], assets }
  assert.equal(u.contractMonthStatus(office, 2026, 9, ctx).status, 'paid')
})
test('stav: méně než předpis = částečně', () => {
  const ctx = { payments: [pay('c-off', 2026, 9, 15000)], contracts: [office], assets }
  assert.equal(u.contractMonthStatus(office, 2026, 9, ctx).status, 'partial')
})
test('stav: skupina – platba proti předpisu VŠECH členů', () => {
  const g1 = { ...office, id: 'g1', assetId: 'a-p1', rent: 1500, groupLabel: 'Skupina X' }
  const g2 = { ...office, id: 'g2', assetId: 'a-p2', rent: 1500, groupLabel: 'Skupina X' }
  const gp = (amount) => ({ id: 'gp', contractId: 'group:Skupina X', groupLabel: 'Skupina X', month: '2026-9', amount, paymentType: 'rent', date: '1. 10. 2026' })
  assert.equal(u.groupMonthStatus('Skupina X', 2026, 9, { payments: [gp(3000)], contracts: [g1, g2], assets }).status, 'paid')
  assert.equal(u.groupMonthStatus('Skupina X', 2026, 9, { payments: [gp(1500)], contracts: [g1, g2], assets }).status, 'partial')
  assert.equal(u.isGroupPayment(gp(1)), true)
})
test('stav: roční smlouva – okno uhrazené kteroukoli platbou v okně', () => {
  const y = { ...office, id: 'y', assetId: 'a-ad', paymentFrequency: 'Ročně', dueDay: '31. 3.', rent: 12000 }
  const ctx = { payments: [pay('y', 2026, 0, 1000)], contracts: [y], assets }
  const s = u.contractMonthStatus(y, 2026, 9, ctx)
  assert.equal(s.rent.status, 'paid')
  assert.equal(s.rent.expected, 1000)
})

// ── Po splatnosti (karta firmy + záložka v Platbách) ──
test('po splatnosti: byt předem = říjen i listopad, kancelář jen říjen', () => {
  const ctx = { payments: [], contracts: [flat, office], assets }
  const items = u.overdueItems(ctx).filter(i => i.y === 2026 && i.m >= 9)
  const keys = items.map(i => `${i.contract.id}|${i.m + 1}`).sort()
  assert.deepEqual(keys, ['c-flat|10', 'c-flat|11', 'c-off|10'])
  const nov = items.find(i => i.contract.id === 'c-flat' && i.m === 10)
  assert.equal(nov.owe, 13000) // nájem + zálohy
  assert.equal(nov.od, 1)
})
test('po splatnosti: zaplacené měsíce se nevypisují, filtr firmy funguje', () => {
  const payments = []
  for (let m = 0; m <= 10; m++) { payments.push(pay('c-flat', 2026, m, 10000)); payments.push(pay('c-flat', 2026, m, 3000, { paymentType: 'deposit' })) }
  const ctx = { payments, contracts: [flat, office], assets }
  assert.equal(u.overdueItems(ctx, s => u.firmOf(s) === 'FIRMA A').filter(i => i.contract.id === 'c-flat').length, 0)
  assert.equal(u.overdueItems(ctx, s => u.firmOf(s) === 'FIRMA B').length, 0)
})
test('po splatnosti: neuhrazená roční smlouva = jedna položka za celé okno', () => {
  const y = { ...office, id: 'y', assetId: 'a-ad', paymentFrequency: 'Ročně', dueDay: '31. 3.', rent: 12000 }
  const items = u.overdueItems({ payments: [], contracts: [y], assets })
  assert.equal(items.length, 1)
  assert.equal(items[0].periodKeys.length, 12)
  assert.equal(items[0].owe, 12000)
})
test('po splatnosti: částečná platba = zbývající částka, hasPayment', () => {
  const ctx = { payments: [pay('c-off', 2026, 9, 15000)], contracts: [office], assets }
  const it = u.overdueItems(ctx).find(i => i.m === 9 && i.y === 2026)
  assert.equal(it.owe, 5000)
  assert.equal(it.rent.hasPayment, true)
})

test('dluh smlouvy: součet, nejstarší dny a poslední celý uhrazený měsíc', () => {
  const payments = []
  for (let m = 0; m <= 7; m++) { payments.push(pay('c-flat', 2026, m, 10000)); payments.push(pay('c-flat', 2026, m, 3000, { paymentType: 'deposit' })) }
  payments.push(pay('c-flat', 2026, 8, 10000)) // září jen nájem, bez záloh = částečně
  const d = u.contractDebt(flat, { payments, contracts: [flat, office], assets })
  assert.equal(d.items.length, 3) // září (zálohy), říjen, listopad (předem)
  assert.equal(d.owe, 3000 + 13000 + 13000)
  assert.deepEqual(d.lastPaid, { y: 2026, m: 7 })
  assert.equal(d.maxDays, 62) // září předem: splatnost 15. 8.
  assert.equal(u.contractDebt(office, { payments: [], contracts: [office], assets }).lastPaid, null)
  const all = []
  for (let m = 0; m <= 10; m++) { all.push(pay('c-flat', 2026, m, 10000)); all.push(pay('c-flat', 2026, m, 3000, { paymentType: 'deposit' })) }
  assert.equal(u.contractDebt(flat, { payments: all, contracts: [flat], assets }), null)
})
test('dluh smlouvy: skupina = dluh celé skupiny', () => {
  const g1 = { ...office, id: 'g1', assetId: 'a-p1', rent: 1500, groupLabel: 'Skupina X' }
  const g2 = { ...office, id: 'g2', assetId: 'a-p2', rent: 1500, groupLabel: 'Skupina X' }
  const gp = (m) => ({ id: `gp${m}`, contractId: 'group:Skupina X', groupLabel: 'Skupina X', month: `2026-${m}`, amount: 3000, paymentType: 'rent', date: '1. 1. 2026' })
  const ctx = { payments: [0, 1, 2, 3, 4, 5, 6, 7, 8].map(gp), contracts: [g1, g2], assets }
  const d = u.contractDebt(g2, ctx)
  assert.equal(d.owe, 3000) // říjen celé skupiny
  assert.deepEqual(d.lastPaid, { y: 2026, m: 8 })
})

// ── Saldo ──
test('saldo: u platby předem zahrnuje i příští měsíc po splatnosti', () => {
  const payments = []
  for (let m = 0; m <= 8; m++) { payments.push(pay('c-flat', 2026, m, 10000)); payments.push(pay('c-flat', 2026, m, 3000, { paymentType: 'deposit' })) }
  const s = u.tenantSaldo('t1', [flat], payments, assets)
  assert.deepEqual(s.firms, [{ firm: 'FIRMA A', rent: -20000, deposit: -6000 }])
})

// ── Navazující smlouvy ──
test('navazující smlouva: součty nezdvojují (currentPerAsset), hasSuccessor', () => {
  const old = { ...office, id: 'old', end: '31. 10. 2026', status: 'archived' }
  const nw = { ...office, id: 'new', start: '1. 11. 2026' }
  assert.equal(u.hasSuccessor(old, [old, nw]), true)
  assert.deepEqual(u.currentPerAsset([old, nw]).map(c => c.id), ['old'])
  assert.deepEqual(u.currentAssetContracts([old, nw], 'a-off').map(c => c.id), ['old'])
})
test('změna nájemce: stará smlouva končí den před předávkou → navazující', () => {
  const old = { ...office, id: 'old', end: '14. 10. 2026', status: 'archived' }
  const nw = { ...office, id: 'new', tenantId: 't9', start: '15. 10. 2026' }
  assert.equal(u.hasSuccessor(old, [old, nw]), true)
  assert.equal(u.hasSuccessor(old, [old, nw], true), false)
})
test('Pozemky a Auta: pronajímatel = sekce předmětu (billing_subject se ignoruje), typ ze sekce', () => {
  const as = [
    { id: 'a-car', type: 'vehicle', unit: 'Auto', subject: 'FIRMA B – Auta' },
    { id: 'a-land', type: 'land', unit: 'Pozemek', subject: 'FIRMA A – Pozemky' },
  ]
  assert.equal(u.contractSubject({ assetId: 'a-car', billingSubject: 'FIRMA A' }, as), 'FIRMA B – Auta')
  assert.equal(u.contractSubject({ assetId: 'a-land', billingSubject: 'FIRMA B' }, as), 'FIRMA A – Pozemky')
  assert.equal(u.contractSubject({ assetId: 'a-ad', billingSubject: 'FIRMA A – Reklama' }, assets), 'FIRMA A – Reklama')
  assert.equal(u.assetTypeOfSection('other'), 'ostatni')
  assert.equal(u.assetTypeOfSection('vehicle'), 'vehicle')
})
test('souběžné smlouvy více nájemců na jednom předmětu se navzájem nenavazují', () => {
  const a = { ...base, id: 'o1', assetId: 'a-ost', tenantId: 't1', start: '1. 1. 2026', end: '', rent: 4000 }
  const b = { ...base, id: 'o2', assetId: 'a-ost', tenantId: 't2', start: '1. 3. 2026', end: '31. 12. 2027', rent: 3500 }
  const c = { ...base, id: 'o3', assetId: 'a-ost', tenantId: 't3', start: '1. 6. 2026', end: '', rent: 2000 }
  const fut = { ...base, id: 'o4', assetId: 'a-ost', tenantId: 't4', start: '1. 1. 2027', end: '', rent: 1000 }
  const all = [a, b, c, fut]
  for (const x of [a, b, c]) assert.equal(u.hasSuccessor(x, all), false)
  assert.equal(u.isEndingWithoutSuccessor(b, all), true)
  assert.deepEqual(u.currentAssetContracts(all, 'a-ost').map(x => x.id), ['o1', 'o2', 'o3'])
})

// ── Historie ──
test('historie: ID smlouvy se při zobrazení nahradí názvem, neznámé v závorce zmizí', () => {
  const id = 'aaaaaaaa-1111-2222-3333-444444444444'
  const ctx = { contracts: [{ id, assetId: 'a-flat', tenantId: 't1' }], assets, tenants: [{ id: 't1', name: 'Novák' }], payments: [] }
  assert.equal(u.prettyLogDetail(`Archivována smlouva: ${id}`, ctx), 'Archivována smlouva: Byt 1 – Novák')
  assert.equal(u.prettyLogDetail('Smazána smlouva: Byt 2 (bbbbbbbb-1111-2222-3333-444444444444)', ctx), 'Smazána smlouva: Byt 2')
  assert.equal(u.prettyLogDetail('Bez ID', ctx), 'Bez ID')
})

// ── Platební morálka ──
test('platební morálka: pozdní a včasné platby, roční okno jen jednou', () => {
  const pays = [
    pay('c-off', 2026, 7, 20000, { date: '10. 8. 2026' }),   // včas (splatnost 15. 8.)
    pay('c-off', 2026, 8, 20000, { date: '20. 9. 2026' }),   // 5 dní pozdě
    pay('c-off', 2026, 9, 20000, { date: '30. 10. 2026' }),  // 15 dní pozdě
    pay('c-flat', 2026, 9, 10000, { date: '1. 10. 2026' }),  // byt předem: splatnost 15. 9. → 16 dní pozdě (jiný nájemce)
  ]
  const d = u.tenantPaymentDiscipline('t2', { payments: pays, contracts: [office, flat] })
  assert.deepEqual(d, { count: 3, late: 2, onTime: 1, avgLate: 10, maxLate: 15 })
  const y = { ...office, id: 'y', tenantId: 't3', paymentFrequency: 'Ročně', dueDay: '31. 3.' }
  const yp = Array.from({ length: 12 }, (_, m) => pay('y', 2026, m, 1000, { date: '10. 4. 2026', id: 'yp' + m }))
  assert.equal(u.tenantPaymentDiscipline('t3', { payments: yp, contracts: [y] }).count, 1)
})

// ── Hodnoty k datu (vývoj nájmu předmětu) ──
test('hodnoty k datu: dodatek uprostřed měsíce platí od svého dne', () => {
  const c = { ...office, amendments: [{ effectiveFrom: '15. 5. 2026', rent: 22000 }, { effectiveFrom: '5. 9. 2026', rent: 23000, flatFee: 500 }] }
  assert.equal(u.getEffectiveValuesAt(c, new Date(2026, 4, 14)).rent, 20000)
  assert.equal(u.getEffectiveValuesAt(c, new Date(2026, 4, 15)).rent, 22000)
  const v = u.getEffectiveValuesAt(c, new Date(2026, 8, 5, 18, 30))
  assert.equal(v.rent, 23000)
  assert.equal(v.flatFee, 500)
})

// ── V nájmu od ──
test('v nájmu od: zapsané datum má přednost, jinak nejstarší smlouva téhož nájemce na předmětu', () => {
  const old = { ...flat, id: 'c-o', start: '1. 7. 2020', status: 'archived', end: '31. 12. 2025' }
  const other = { ...flat, id: 'c-x', tenantId: 't9', start: '1. 1. 2015', status: 'archived', end: '30. 6. 2020' }
  assert.equal(u.tenancySince(flat, [flat, old, other]), '1. 7. 2020')
  assert.equal(u.tenancySince({ ...flat, tenancySince: '1. 9. 2016' }, [flat, old]), '1. 9. 2016')
  assert.equal(u.tenancySince(flat, [flat, { ...old, tenancySince: '1. 3. 2018' }]), '1. 3. 2018')
  assert.equal(u.tenancySince(flat, [flat]), '1. 1. 2026')
  assert.equal(u.tenancySince({ ...flat, start: '' }, []), '')
})

// ── Blokace navýšení nájmu ──
test('blokace navýšení: rok od začátku smlouvy, poslední den svítí, další už ne', () => {
  assert.deepEqual(u.rentIncreaseLock({ ...flat, start: '1. 1. 2026', amendments: [] }),
    { reason: 'start', since: '1. 1. 2026', until: '1. 1. 2027' })
  assert.equal(u.rentIncreaseLock({ ...flat, start: '17. 10. 2025', amendments: [] }).until, '17. 10. 2026')
  assert.equal(u.rentIncreaseLock({ ...flat, start: '16. 10. 2025', amendments: [] }), null)
  assert.equal(u.rentIncreaseLock({ ...flat, start: '', amendments: [] }), null)
})

test('blokace navýšení: rok od poslední valorizace, pole i dodatek se zvýšením nájmu', () => {
  const old = { ...flat, start: '1. 1. 2020', rent: 10000, amendments: [] }
  assert.equal(u.rentIncreaseLock(old), null)
  assert.deepEqual(u.rentIncreaseLock({ ...old, valorizationDate: '1. 4. 2026' }),
    { reason: 'valorization', since: '1. 4. 2026', until: '1. 4. 2027' })
  assert.equal(u.rentIncreaseLock({ ...old, valorizationDate: '1. 4. 2025' }), null)
  const raised = { ...old, amendments: [{ effectiveFrom: '1. 3. 2026', rent: 11000 }] }
  assert.equal(u.rentIncreaseLock(raised).until, '1. 3. 2027')
  // novější z obou dat rozhoduje
  assert.equal(u.rentIncreaseLock({ ...raised, valorizationDate: '1. 4. 2026' }).until, '1. 4. 2027')
  // valorizace v prvním roce smlouvy posouvá blokaci dál
  assert.equal(u.rentIncreaseLock({ ...raised, start: '1. 2. 2026' }).reason, 'valorization')
})

test('blokace navýšení: nepočítá snížení, dodatek bez nájmu ani budoucí změnu', () => {
  const old = { ...flat, start: '1. 1. 2020', rent: 10000 }
  assert.equal(u.rentIncreaseLock({ ...old, amendments: [{ effectiveFrom: '1. 3. 2026', rent: 9000 }] }), null)
  assert.equal(u.rentIncreaseLock({ ...old, amendments: [{ effectiveFrom: '1. 3. 2026', deposit: 3000 }] }), null)
  assert.equal(u.rentIncreaseLock({ ...old, amendments: [{ effectiveFrom: '1. 1. 2027', rent: 11000 }] }), null)
  assert.equal(u.rentIncreaseLock({ ...old, amendments: [], valorizationDate: '1. 1. 2027' }), null)
})

test('DPH smlouvy: ruční volba, firma pronajímatele (u aut sekce předmětu), byty bez DPH', () => {
  const groups = [{ val: 'METROPOLE CB', isVatPayer: true }, { val: 'Bürger Pavel', isVatPayer: false }]
  const assets = [
    { id: 'car', type: 'vehicle', subject: 'METROPOLE CB – Auta' },
    { id: 'off', type: 'commercial', subject: 'Bürger Pavel – Komerční prostory' },
    { id: 'flat', type: 'residential', subject: 'METROPOLE CB – Byty' },
  ]
  // auto: fakturační subjekt na smlouvě se ignoruje, rozhoduje sekce předmětu
  assert.equal(u.contractVatPayer({ assetId: 'car', billingSubject: 'Bürger Pavel – Komerční prostory' }, assets, groups), true)
  assert.equal(u.contractVatPayer({ assetId: 'off' }, assets, groups), false)
  assert.equal(u.contractVatPayer({ assetId: 'off', billingSubject: 'METROPOLE CB – Komerční prostory' }, assets, groups), true)
  assert.equal(u.contractVatPayer({ assetId: 'off', vatExempt: 2 }, assets, groups), true)
  assert.equal(u.contractVatPayer({ assetId: 'car', vatExempt: 1 }, assets, groups), false)
  assert.equal(u.contractShowsVat({ assetId: 'car' }, assets, groups), true)
  assert.equal(u.contractShowsVat({ assetId: 'flat' }, assets, groups), false)
  assert.equal(u.contractShowsVat({ assetId: 'flat', vatExempt: 2 }, assets, groups), false)
})

test('volné od: den po konci poslední skončené smlouvy, jen bez platné smlouvy', () => {
  const ended = { ...base, id: 'e1', assetId: 'a1', status: 'archived', start: '1. 1. 2025', end: '31. 8. 2026' }
  const older = { ...base, id: 'e0', assetId: 'a1', status: 'archived', start: '1. 1. 2024', end: '31. 12. 2024' }
  assert.deepEqual(u.assetFreeSince([older, ended], 'a1'), { date: '1. 9. 2026', days: 45 })
  // nikdy nepronajato
  assert.equal(u.assetFreeSince([], 'a1'), null)
  // platná smlouva (i ukončená s budoucím koncem) = není volné
  const cur = { ...base, id: 'c1', assetId: 'a1', status: 'archived', start: '1. 1. 2026', end: '31. 12. 2026' }
  assert.equal(u.assetFreeSince([ended, cur], 'a1'), null)
  assert.equal(u.assetFreeSince([ended, { ...base, id: 'c2', assetId: 'a1', start: '1. 9. 2026', end: '' }], 'a1'), null)
})

test('aktuální období smlouvy: poslední prodloužení dodatkem, které už začalo; bez prodloužení null', () => {
  const am = (effectiveFrom, termFrom, termTo, rent) => ({ effectiveFrom, termFrom, termTo, rent })
  const c = { ...base, start: '5. 9. 2023', end: '4. 9. 2029', rent: 15000,
    amendments: [am('1. 3. 2025', null, null, 15500), am('1. 9. 2026', '5. 9. 2026', '4. 9. 2029', 17000), am('1. 9. 2027', '5. 9. 2027', '4. 9. 2030', null)] }
  const t = u.currentTerm(c)
  assert.equal(t.from, '5. 9. 2026')
  assert.equal(t.to, '4. 9. 2029')
  // jen změna částek = žádné prodloužení
  assert.equal(u.currentTerm({ ...base, start: '1. 1. 2024', amendments: [am('1. 3. 2025', null, null, 100)] }), null)
  // prodloužení bez změny nájmu blokaci navýšení neobnoví (počítá se dál od začátku smlouvy / posledního navýšení)
  const noRaise = { ...base, start: '1. 1. 2024', rent: 10000, amendments: [am('1. 9. 2026', '1. 9. 2026', '31. 8. 2029', null)] }
  assert.equal(u.rentIncreaseLock(noRaise), null)
  // prodloužení se zvýšením nájmu = nový rok od účinnosti dodatku
  const raise = { ...base, start: '1. 1. 2024', rent: 10000, amendments: [am('1. 9. 2026', '1. 9. 2026', '31. 8. 2029', 11000)] }
  assert.equal(u.rentIncreaseLock(raise)?.until, '1. 9. 2027')
})
test('budoucí smlouvy předmětu (upcomingAssetContracts): jen nezačaté, podle začátku', () => {
  const mk = (id, start, end = '', status = 'active') => ({ ...base, id, assetId: 'a-car', tenantId: id, start, end, status, rent: 1000 })
  const old = mk('old', '1. 9. 2023', '31. 12. 2026')
  const f1 = mk('f1', '1. 2. 2027'), f2 = mk('f2', '1. 1. 2027')
  assert.deepEqual(u.upcomingAssetContracts([old, f1, f2], 'a-car').map(c => c.id), ['f2', 'f1'])
  assert.deepEqual(u.upcomingAssetContracts([f1, f2], 'a-car').map(c => c.id), ['f2', 'f1'])
  assert.deepEqual(u.upcomingAssetContracts([f1], 'a-car').map(c => c.id), ['f1'])
  assert.deepEqual(u.upcomingAssetContracts([old], 'a-car'), [])
  // zobrazení: dnes platná má přednost; jinak všechny s nejbližším začátkem
  const f3 = mk('f3', '1. 1. 2027')
  assert.deepEqual(u.shownAssetContracts([old, f1, f2], 'a-car').map(c => c.id), ['old'])
  assert.deepEqual(u.shownAssetContracts([f1, f2, f3], 'a-car').map(c => c.id), ['f2', 'f3'])
  assert.deepEqual(u.upcomingAssetContracts([old, mk('x', '1. 1. 2027', '', 'archived')], 'a-car'), [])
})
test('automatické ukončení: jen propadlá smlouva, za kterou už běží nová', () => {
  const as = [{ id: 'flat', type: 'residential' }, { id: 'car', type: 'vehicle' }]
  const mk = (id, assetId, tenantId, start, end = '', status = 'active') => ({ ...base, id, assetId, tenantId, start, end, status, rent: 1000 })
  const ids = (cs, keep) => u.autoEndCandidates(cs, as, keep).map(x => `${x.contract.id}>${x.next.id}`)
  const old = mk('old', 'flat', 't1', '1. 1. 2025', '30. 9. 2026')
  assert.deepEqual(ids([old]), [])                                                        // nic nenavazuje → propadlá, čeká
  assert.deepEqual(u.expiredContracts([old]).map(c => c.id), ['old'])
  assert.deepEqual(ids([old, mk('n', 'flat', 't1', '1. 10. 2026')]), ['old>n'])
  assert.deepEqual(ids([old, mk('n', 'flat', 't2', '1. 10. 2026')]), ['old>n'])           // byt: i nový nájemce
  assert.deepEqual(ids([old, mk('n', 'flat', 't1', '1. 11. 2026')]), [])                  // nová ještě neběží
  assert.deepEqual(ids([old, mk('n', 'flat', 't1', '1. 10. 2026')], ['old|30. 9. 2026']), []) // vrácená zpět
  assert.deepEqual(ids([mk('last', 'flat', 't1', '1. 1. 2025', '16. 10. 2026'), mk('n', 'flat', 't1', '16. 10. 2026')]), []) // poslední den ještě platí
  const car = mk('car', 'car', 't1', '1. 1. 2025', '30. 9. 2026')
  assert.deepEqual(ids([car, mk('n', 'car', 't2', '1. 10. 2026')]), [])                   // auto: jiný nájemce nenahrazuje
  assert.deepEqual(ids([car, mk('x', 'car', 't2', '1. 10. 2026'), mk('n', 'car', 't1', '1. 10. 2026')]), ['car>n'])
})
