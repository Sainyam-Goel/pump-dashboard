export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function creditKind(type) {
  return type === 'debit' ? 'given' : ['credit','payment'].includes(type) ? 'received' : 'unknown';
}

export function shiftDate(date, days) {
  const value = new Date(date+'T12:00:00Z');
  value.setUTCDate(value.getUTCDate()+days);
  return value.toISOString().slice(0,10);
}

export function allocateCollections(claims, records, lagDays = 1) {
  const available = records.map((row,index)=>({...row,index,remaining:Number(row.amount)||0}));
  const byDate = new Map();
  for (const record of available) {
    if (!byDate.has(record.date)) byDate.set(record.date, []);
    byDate.get(record.date).push(record);
  }
  const allocations=[];let claimed=0,matched=0;
  for (const claim of [...claims].sort((a,b)=>a.date.localeCompare(b.date))) {
    let remaining=Number(claim.amount)||0;claimed+=remaining;
    for (let lag=0;lag<=lagDays && remaining>0;lag++) {
      for (const record of byDate.get(shiftDate(claim.date,lag)) || []) {
        if (remaining <= 0) break;
        if (record.remaining <= 0) continue;
        const amount=Math.min(remaining,record.remaining);
        remaining-=amount;record.remaining-=amount;matched+=amount;
        allocations.push({claim_date:claim.date,record_index:record.index,record_date:record.date,amount});
      }
    }
  }
  return {claimed,matched,unmatched_claim:claimed-matched,
          unmatched_records:available.reduce((sum,row)=>sum+row.remaining,0),allocations};
}

export function csvCell(value) {
  if(value==null) return '';
  let text=String(value);
  if(typeof value==='string' && /^[=+\-@\t\r]/.test(text)) text="'"+text;
  return /[",\n\r]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;
}

// Kharcha bins are the hisaab viewer's categories (ops/categories.json; its kharcha part is deployed as categories.json),
// chosen as the viewer chooses: your choice for that line, then for every line written so, then the first rule whose
// pattern matches the label. An expense row has no place on the page, so a one-line choice is found by its date, label
// and amount (two lines alike on one day can't be told apart here). Kharcha rules don't test the line's kind ('item'):
// a row here doesn't carry it.
export function kharchaCategory(row, cats) {
  const line = Object.entries(cats.lines).find(([key, v]) => key.startsWith(row.date + '/') && v.label === row.category &&
    Math.abs(v.amount - row.amount) < 0.01);
  if (line) return line[1].category;
  const label = cats.labels['kharcha:' + String(row.category || '').replace(/\s*\([^()]*\)\s*$/, '').trim()];
  if (label) return label;
  const rule = cats.kharcha.rules.find(r => !r.pattern || new RegExp(r.pattern, 'i').test(row.category || ''));
  return rule ? rule.category : cats.kharcha.fallback;
}

export const fyStart = '2026-04-01';
export const derivedClose = row => row?.input_source === 'independent operator close';

// Match sql/003 source_date without interpreting transaction timestamps in the browser's timezone.
export function deductionTotals(records) {
  const totals = new Map();
  for (const row of records) {
    const raw = row.transaction_date || '';
    let date;
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) date = raw.slice(0,10);
    else if (/^\d{2}-\d{2}-\d{4}/.test(raw)) date = raw.slice(0,10).split('-').reverse().join('-');
    else if (/^\d{2}\/\d{2}\/\d{4}/.test(raw)) date = raw.slice(6,10)+'-'+raw.slice(0,2)+'-'+raw.slice(3,5);
    else if (/^\d{2}\.\d{2}\.\d{2}$/.test(raw)) date = '20'+raw.split('.').reverse().join('-');
    if (date && row.net_amount<0) totals.set(date,(totals.get(date)||0)-Number(row.net_amount));
  }
  return totals;
}

// Match only explicit zero-sale deductions. POS processing fees are separate.
// The signed-in Hisaab viewer identifies the instrument and confirms rentals.
export function compareDigital(pages, statement, key, deductions = new Map()) {
  const byDay = new Map(statement.map(row => [row.date, row]));
  let netFees = 0;
  const claims = pages.map(page => {
    const amount = Number(page[key]) || 0;
    const sale = byDay.get(page.date);
    const fee = deductions.get(page.date);
    if (key === 'phonepe' && amount > 0 && fee > 0 && sale &&
        Math.round((amount+fee)*100) === Math.round(Number(sale.gross_amount)*100)) {
      netFees += fee;
      return {date:page.date, amount:Number(sale.gross_amount)};
    }
    return {date:page.date, amount};
  });
  const result = allocateCollections(claims, statement.map(r=>({date:r.date,amount:r.gross_amount})), 0);
  return {...result, claimed:result.claimed-netFees, matched:result.matched-netFees, netFees};
}

export function ioclMonths(bank, supplier) {
  const months = {};
  function add(date, field, amount) {
    if (!date || date < fyStart || amount == null) return;
    const month = date.slice(0,7);
    const row = months[month] ??= {month, paid:0, billed:0};
    row[field] += Number(amount);
  }
  for (const t of bank) add(t.date, 'paid', t.withdrawal);
  for (const t of supplier) if (t.category === 'fuel_invoice') add(t.date, 'billed', t.debit);
  let variance = 0;
  return Object.keys(months).sort().map(key => {
    const row = months[key];
    variance += row.paid - row.billed;
    return {...row, variance};
  });
}

// Use elapsed calendar days as the denominator, including dates absent from both sources.
export function monthlyComparison(sales, ledger, start, end) {
  const recorded = new Map(sales.map(r=>[r.date,r]));
  const pages = new Map(ledger.map(r=>[r.date,r]));
  const months = {};
  for (let date=start; date<=end; date=shiftDate(date,1)) {
    const month = date.slice(0,7);
    const item = months[month] ??= {month,expected:0,compared:0,hsd:0,ms:0,revenue:0,book:0,missing:[]};
    item.expected++;
    const row = recorded.get(date), page = pages.get(date);
    const reason = !row ? 'no IRAS' : !row.sales_complete || row.fuel_revenue == null || row.hsd_liters == null || row.ms_liters == null ? 'incomplete IRAS'
      : !page ? 'no ledger' : derivedClose(page) ? 'derived close'
      : page.hsd_income == null || page.ms_income == null ? 'missing fuel amount' : null;
    if (reason) {
      item.missing.push({date,reason});
      continue;
    }
    item.compared++;
    item.hsd += Number(row.hsd_liters);
    item.ms += Number(row.ms_liters);
    item.revenue += Number(row.fuel_revenue);
    item.book += Number(page.hsd_income) + Number(page.ms_income);
  }
  return Object.values(months).map(row=>({...row,diff:row.book-row.revenue,
    percent:row.revenue?100*(row.book-row.revenue)/row.revenue:null}));
}

// Compare equal windows of credit movements. Opening balances and contractual terms are separate evidence.
export function creditActivity(events, end) {
  const result = new Map();
  const current = shiftDate(end,-29), previous = shiftDate(end,-59);
  if (previous < fyStart) return result;
  for (const event of events) {
    if (event.date < fyStart || event.date < previous || event.date > end) continue;
    const kind = creditKind(event.type);
    if (kind === 'unknown') continue;
    const activity = result.get(event.party_name) || {current:0,previous:0};
    const amount = Number(event.amount) || 0;
    activity[event.date>=current?'current':'previous'] += kind==='given' ? amount : -amount;
    result.set(event.party_name,activity);
  }
  return result;
}

export const money = n => n==null?'':Math.round((Number(n)||0)*100)/100;

export function daysInRange(start, end) {
  const out = [];
  for (let date=start; date<=end; date=shiftDate(date,1)) out.push(date);
  return out;
}

export function periodRange(period, anchor) {
  if (period === 'day') return {start:anchor,end:anchor};
  if (period === 'week') {
    const dow = (new Date(anchor+'T12:00:00Z').getUTCDay()+6)%7;
    const start = shiftDate(anchor,-dow);
    return {start,end:shiftDate(start,6)};
  }
  const start = anchor.slice(0,7)+'-01';
  const last = new Date(Date.UTC(Number(anchor.slice(0,4)),Number(anchor.slice(5,7)),0)).getUTCDate();
  return {start,end:anchor.slice(0,7)+'-'+String(last).padStart(2,'0')};
}

export function trendData({period, anchor, start, end, ledgerByDate: L}) {
  const days = period==='day' ? daysInRange(shiftDate(anchor,-13),anchor) : daysInRange(start,end);
  return {days,income:days.map(d=>L[d]?(L[d].total_income||0):null),
    expenses:days.map(d=>L[d]?(L[d].total_expenses||0):null)};
}

export function reviewPeriod({a, end, today, ledgerByDate, salesByDate, digitalSales, deductions, deliveries}) {
  const days = a.facts.filter(day=>day.date>=fyStart && day.date<today);
  if (!days.length) return {days,flagged:[],litres:0,perLitre:null,fuels:[]};
  const byDate = new Map(digitalSales.map(row=>[row.date+row.provider,row]));
  const gaps = new Map(a.dailyGaps.map(g=>[g.date,g.gap]));
  const jumps = new Map(a.breaks.map(b=>[b.date,b.jump]));
  const flagged = [];
  for (const day of days) {
    const d = day.date, page = ledgerByDate[d], issues = [];
    if (day.kind!=='complete') issues.push(day.kind==='estimated' ? 'meter estimate' : day.reason);
    if (day.provisional) issues.push('stock valuation incomplete');
    if (a.cashMissing.includes(d)) issues.push('missing cash figures');
    if (gaps.has(d)) issues.push({text:'expected less written close ',amount:gaps.get(d),format:'currency'});
    if (jumps.has(d)) issues.push({text:'opening jump ',amount:jumps.get(d),format:'currency'});
    if (Number(page?.hisaab_fark)) issues.push({text:'drawer difference ',amount:Math.abs(page.hisaab_fark),format:'currency'});
    if (derivedClose(page)) issues.push('operator close uses statement amounts');
    else if (page) {
      for (const [provider,key,label] of [['phonepe','phonepe','PhonePe'],['cc_machine','hdfc_card','Card']]) {
        const row = byDate.get(d+provider);
        if (!row) { if (Number(page[key])) issues.push(label+' statement missing'); continue; }
        const result = compareDigital([page],[row],key,deductions ?? undefined);
        if (result.netFees) issues.push({text:'PhonePe deduction matches · check ',amount:result.netFees,format:'currency',suffix:' deduction'});
        else if (Math.abs(result.unmatched_claim-result.unmatched_records)>0.005)
          issues.push({text:label+' ledger less gross ',amount:result.unmatched_claim-result.unmatched_records,format:'number'});
      }
    }
    if (issues.length) flagged.push({date:d,issues});
  }
  const counted = days.filter(day=>['estimated','complete'].includes(day.kind));
  const litres = counted.reduce((sum,day)=>sum+day.litres,0);
  const perLitre = litres && a.estimate.net!=null && a.facts[0].date>=fyStart ? a.estimate.net/litres : null;
  const fuels = ['hsd','ms'].map(fuel=>{
    const rows = counted.map(day=>salesByDate[day.date]).filter(r=>r.sales_complete && r[fuel+'_cost_estimate']!=null && r[fuel+'_revenue']!=null);
    const volume = rows.reduce((sum,r)=>sum+Number(r[fuel+'_liters']),0);
    const margin = rows.reduce((sum,r)=>sum+Number(r[fuel+'_revenue'])-Number(r[fuel+'_cost_estimate']),0);
    const drops = deliveries.filter(r=>r.date>=days[0].date && r.date<=end && Number(r[fuel+'_invoice'])>0);
    const measured = drops.filter(r=>Number(r[fuel+'_actual'])>0).map(r=>({date:r.date,delta:Number(r[fuel+'_actual'])-Number(r[fuel+'_invoice'])}));
    return {fuel,perLitre:volume>0?margin/volume:null,drops:drops.length,measured,
      total:measured.reduce((sum,r)=>sum+r.delta,0)};
  });
  return {days,flagged,litres,perLitre,fuels};
}

export function creditEntries(credits, from, to) {
  return credits.filter(c=>(!from || c.date>=from) && (!to || c.date<=to))
    .map(c=>({...c,meaning:creditKind(c.type)}));
}

export function expenseEntries(expenses, cats, from, to) {
  return expenses.filter(e=>(!from || e.date>=from) && (!to || e.date<=to))
    .map(e=>({...e,bin:kharchaCategory(e,cats)}));
}

export function creditSummary(credits, start, end) {
  // Credits for the period — given (udhar) vs received back
  const cIn = Object.create(null), cOut = Object.create(null);
  credits.forEach(r => {
    if (r.date < start || r.date > end) return;
    const amt = Number(r.amount) || 0;
    const key = r.party_name || '?';
    if(creditKind(r.type)==='given') cIn[key]=(cIn[key]||0)+amt;
    else if(creditKind(r.type)==='received') cOut[key]=(cOut[key]||0)+amt;
  });
  const cKeys = [...new Set([...Object.keys(cIn),...Object.keys(cOut)])];

  cKeys.sort((a,b)=>((cIn[b]||0)-(cOut[b]||0))-((cIn[a]||0)-(cOut[a]||0)));
  const parties = cKeys.map(party=>({party,given:cIn[party]||0,received:cOut[party]||0}));
  const given = parties.reduce((sum,row)=>sum+row.given,0), received = parties.reduce((sum,row)=>sum+row.received,0);
  return {parties,net:given-received};
}

export function customerActivity({credits, customerBalances, parties, today}) {
  const recorded = customerBalances.filter(row=>parties.some(p=>p.party===row.party_name) || Number(row.verified_outstanding)>0);
  const exposure = customerBalances.reduce((sum,r)=>sum+Math.max(0,Number(r.verified_outstanding)||0),0);
  const movement = creditActivity(credits,shiftDate(today,-1));
  return recorded.map(row=>{
    const amount = row.verified_outstanding;
    return {...row,share:amount>0 && exposure>0?100*amount/exposure:null,
      age:row.last_repayment_date?Math.floor((Date.parse(today)-Date.parse(row.last_repayment_date))/86400000):null,
      recent:movement.get(row.party_name)};
  });
}

export function expenseSummary(expenses, cats, start, end) {
  // Expenses grouped by BIN (with per-category detail)
  const eAgg = Object.create(null);        // bin → { total, items: {category: amt} }; bins are user-named
  expenses.forEach(r => {
    if (r.date < start || r.date > end) return;
    const bin = kharchaCategory(r,cats);
    const cat = r.category || '?';
    if (!eAgg[bin]) eAgg[bin] = { total: 0, items: Object.create(null) };
    eAgg[bin].total += Number(r.amount) || 0;
    eAgg[bin].items[cat] = (eAgg[bin].items[cat] || 0) + (Number(r.amount) || 0);
  });
  const bins = Object.keys(eAgg).sort((a, b) => eAgg[b].total - eAgg[a].total);
  const groups = bins.map(bin=>({bin,...eAgg[bin],items:Object.entries(eAgg[bin].items).sort((a,b)=>b[1]-a[1])}));
  return {bins:groups,total:groups.reduce((sum,b)=>sum+b.total,0)};
}

export function settlementSummary({digitalSales, ledger, start, end, deductions}) {
  const rows=digitalSales.filter(row=>row.date>=start && row.date<=end);
  const claims=ledger.filter(row=>row.date>=start && row.date<=end);
  const providers = [];
  for(const [provider,key,label] of [['phonepe','phonepe','PhonePe'],['cc_machine','hdfc_card','Card']]){
    const derived = new Set(claims.filter(derivedClose).map(row=>row.date));
    const statement=rows.filter(row=>row.provider===provider);
    const result=compareDigital(claims.filter(row=>!derived.has(row.date)),
      statement.filter(row=>!derived.has(row.date)),key,deductions ?? undefined);
    const gross=statement.reduce((sum,row)=>sum+Number(row.gross_amount),0);
    const fees=statement.reduce((sum,row)=>sum+Number(row.fees),0);
    const net=statement.reduce((sum,row)=>sum+Number(row.net_amount),0);
    providers.push({provider,label,result,gross,fees,net,derived:derived.size,coverage:statement.length>0});
  }
  return providers;
}

export function ioclComparison(bank, supplier) {
  return {rows:ioclMonths(bank,supplier),
    available:bank.some(t=>t.date>=fyStart) && supplier.some(t=>t.date>=fyStart && t.category==='fuel_invoice')};
}

export function financeDates(sales, ledger, today) {
  return {allDates:[...new Set([...ledger.map(row=>row.date),...sales.map(row=>row.date)])].sort(),
    latestDate:[...sales,...ledger].reduce((last,row)=>row.date<today && (!last || row.date>last)?row.date:last,null)};
}

export function sourceHealth({todayISO, bankAll, padData, invoiceDates, calendarSales, ledger, settlements, settlementHealth, deliveries}) {
  const behind = lastD => lastD ? Math.max(0, Math.round((new Date(todayISO) - new Date(lastD)) / 864e5)) : null;
  const lastOf = arr => arr.length ? arr[arr.length - 1].date : null;
  const firstOf = arr => arr.length ? arr[0].date : null;

  const sources = [
    { name: 'HDFC bank statement', ...bankAll, unavailable: bankAll == null, limit: 14, note: 'manual export' },
    { name: 'IOCL supplier ledger', rows: padData ? padData.length : 0, first: padData?.[0]?.date, last: padData?.at(-1)?.date, limit: 30, note: 'full statement; balance-chain verified' },
    { name: 'Tanker invoices (SDMS)', ...invoiceDates, unavailable: invoiceDates == null, limit: 14, note: 'priced &amp; verified vs PAD' },
    { name: 'IRAS calendar sales', rows: calendarSales.length, first: calendarSales[0]?.date, last: calendarSales.at(-1)?.date, limit: 2, note: 'IST midnight-to-midnight; matching revenue and cost population' },
    { name: 'OCR hisaab (daily ledger)', rows: ledger.length, first: ledger.length ? ledger[0].date : null, last: ledger.length ? ledger[ledger.length - 1].date : null, limit: 7, note: 'manual OCR entry' },
    { name: 'Settlements (PhonePe/CC)', ...(settlementHealth === undefined
      ? {rows: settlements.length, first: firstOf(settlements), last: lastOf(settlements)}
      : {...settlementHealth, unavailable: settlementHealth == null}), limit: 4, note: 'statement-derived' },
    { name: 'Register offloads', rows: deliveries.length, first: firstOf(deliveries), last: lastOf(deliveries), limit: 30, note: 'physical register pages' },
  ];

  return sources.map(source=>{
    const behindDays = behind(source.last);
    return {...source,behind:behindDays,status:source.unavailable?'unavailable':!source.last?'empty':behindDays>source.limit?'stale':'fresh'};
  });
}

export function presentDates(start, end, salesByDate, ledgerByDate) {
  return daysInRange(start,end).filter(date=>salesByDate[date] || ledgerByDate[date]);
}

export function supplierSummary(accounts, entries) {
  return {accounts:accounts.map(account=>({...account,balance:Number(account.closing_balance)})),
    recent:[...(entries||[])].reverse().slice(0,5).map(entry=>({...entry,
      isCredit:Number(entry.credit)>0,amount:Number(entry.credit)||Number(entry.debit)}))};
}

// All monetary results come from the same invoker-rights PostgreSQL snapshot.
export function readReport(report, start, end) {
  const dates = daysInRange(start,end);
  if (report?.facts?.length!==dates.length || dates.some((date,i)=>report.facts[i].date!==date))
    throw new Error('Incomplete finance report');
  const facts=report.facts.map(day=>day.reason==='sales gap'
    ? {...day,reason:'sales gap '+Number(day.meterGap).toLocaleString('en-IN',{maximumFractionDigits:1})+' L'} : day);
  return {...report,facts,
    missing:facts.filter(day=>day.kind!=='complete'),
    notCounted:facts.filter(day=>day.kind==='incomplete'),
    cashMissing:facts.filter(day=>day.cashMissing).map(day=>day.date),
    breaks:facts.filter(day=>day.jump!=null).map(({date,jump})=>({date,jump,previous:shiftDate(date,-1)})),
    dailyGaps:facts.filter(day=>day.gap!=null).map(({date,gap})=>({date,gap})),
    valuation:report.unreadCount?report.unreadCount+' unread':'',
  };
}

export function pnlEstimate(a) {
  return {gross:a.gross,net:a.estimate.net};
}

// The month's costs that the operating estimate leaves out (sql/20261222120000_profit_adjustments.sql). The final figure
// is shown only when each cost is known: a month still open, or a statement not loaded yet, has none.
export function monthProfit(a, end, familyFuel = 0) {
  const x = a.adjustments;
  const net = a.estimate.net, smallSales = a.other ? 0 : x.smallSales;  // lube sales, when entered, already hold these
  const interest = x.coopThrough >= end ? x.coopInterest : null;
  const known = net != null && !a.estimate.beforeKharchaDays && x.fuelLoss != null && interest != null;
  const profit = known ? net - x.fuelLoss - interest - x.discounts + smallSales : null;
  return {fuelLoss:x.fuelLoss, litres:x.fuelLossLitres, gaugeJumps:x.gaugeJumps, interest, interestThrough:x.coopThrough, discounts:x.discounts,
    smallSales, familyFuel, profit, beforeFamily:known && familyFuel ? profit + familyFuel : null};
}

export function cashContinuity(a) {
  return {expected:a.expected,gap:a.cashGap,cashInHand:a.cashInHand,needsReview:Math.abs(a.cashGap)>2};
}

export function dailyFinancials({dates, facts}) {
  return dates.map(date=>{
    const day=facts.get(date);
    if (!day) throw new Error('Missing daily report for '+date);
    const ledger=day.page||{},sales=day.sale;
    return {date,ledger,sales,day,net:day.net,
      otherIncome:ledger.total_income==null?null:ledger.total_income-(ledger.hsd_income||0)-(ledger.ms_income||0),
      status:day.kind+(day.reason?' • '+day.reason:'')+(day.provisional?' • provisional stock':'')};
  });
}
