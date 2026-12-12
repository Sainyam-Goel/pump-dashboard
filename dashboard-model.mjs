export function shiftDateBy(date, days) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Shift dates name the END of the 9AM→9AM window, in IST.
export function completedShiftDate(now) {
  const ist = new Date(now.getTime() + 330 * 60000);
  const date = ist.toISOString().slice(0, 10);
  return ist.getUTCHours() >= 9 ? date : shiftDateBy(date, -1);
}

export function tankObservationTime(value) {
  if (typeof value !== 'string') return NaN;
  // Unzoned observation dates/times belong to IST, never the viewer's timezone.
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/);
  if (!match || Number(match[2].slice(0, 2)) > 23 || Number(match[2].slice(3)) > 59 || Number(match[3] || 0) > 59) return NaN;
  const day = new Date(match[1] + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== match[1]) return NaN;
  return Date.parse(match[1] + 'T' + match[2] + ':' + (match[3] || '00') + (match[4] || '') + (match[5] || '+05:30'));
}

export function newestTankObservation(live, snapshot, tank, field, now) {
  // The ATG reports zero during gauge outages. Keep the last real reading and its own timestamp.
  const candidates = live.filter(row => String(row.tank_no) === tank).map(row => ({
    volume: row.volume, water: row.water, time: tankObservationTime(row.observed_at)
  }));
  if (snapshot) candidates.push({ volume: snapshot[field + '_volume'], water: snapshot[field + '_water'],
    time: tankObservationTime(snapshot.date + 'T' + snapshot.time_str) });
  return candidates.filter(row => row.volume != null && String(row.volume).trim() !== '' && Number.isFinite(Number(row.volume)) && Number(row.volume) > 100 &&
    Number.isFinite(row.time) && row.time <= now).sort((a, b) => b.time - a.time)[0];
}

export function shiftHistory(rows, date) {
  return rows.filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.shift_date) && r.shift_date <= date)
    .sort((a, b) => a.shift_date.localeCompare(b.shift_date));
}

export function summarizeShift(stats) {
  return {
    hsdLiters: Math.round(stats.hsd_total_l), msLiters: Math.round(stats.ms_total_l),
    hsdIncome: Math.round(stats.hsd_total_amt), msIncome: Math.round(stats.ms_total_amt),
    totalIncome: Math.round(stats.hsd_total_amt + stats.ms_total_amt),
    totalTxns: Number(stats.hsd_txns) + Number(stats.ms_txns),
    hsdAvgAmount: stats.hsd_txns > 0 ? Math.round(stats.hsd_total_amt / stats.hsd_txns) : null,
    hsdAvgLiters: stats.hsd_txns > 0 ? stats.hsd_total_l / stats.hsd_txns : null,
    msAvgAmount: stats.ms_txns > 0 ? Math.round(stats.ms_total_amt / stats.ms_txns) : null,
    msAvgLiters: stats.ms_txns > 0 ? stats.ms_total_l / stats.ms_txns : null,
  };
}

export function salesHistory(complete) {
  return complete.slice(-400).map(d => ({
    date: d.shift_date, hsd_sale_liters: d.hsd_liters, ms_sale_liters: d.ms_liters,
    hsd_income: d.hsd_income, ms_income: d.ms_income, total_income: d.total_income
  }));
}

export function aggregateSales(data, period) {
  if (period === 'daily') return data.slice(-30).map(r => ({
    date: r.date, hsd: Number(r.hsd_sale_liters) || 0, ms: Number(r.ms_sale_liters) || 0
  }));
  const buckets = {};
  data.forEach(r => {
    const key = period === 'weekly' ? shiftDateBy(r.date, -new Date(r.date + 'T00:00:00Z').getUTCDay()) : r.date.slice(0, 7);
    if (!buckets[key]) buckets[key] = { hsd: 0, ms: 0 };
    buckets[key].hsd += Number(r.hsd_sale_liters) || 0;
    buckets[key].ms += Number(r.ms_sale_liters) || 0;
  });
  return Object.entries(buckets).sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, totals]) => ({date, ...totals}));
}

export function cashSummary(rows, todayISO) {
  const today = rows[0];
  const prevCash = Number(rows[1]?.total_cash) || 0;
  const currCash = Number(today.total_cash) || 0;
  return {prevCash, diff: currCash - prevCash,
    daysStale: Math.round((new Date(todayISO) - new Date(today.date)) / 86400000)};
}

export function irasFreshness(lastDate, today) {
  const diffDays = Math.floor((new Date(today) - new Date(lastDate)) / 86400000);
  return {diffDays, severity: diffDays <= 1 ? 'green' : diffDays <= 3 ? 'orange' : 'red'};
}

export function tankEstimate(observation, now) {
  if (!observation) return null;
  const volume = Number(observation.volume);
  const water = Number(observation.water) || 0;
  return {volume, water, percent: Math.min(100, (volume / 20000) * 100),
    low: volume < 3000, highWater: water > 5, stale: now - observation.time > 3 * 3600000};
}

export function tankChartStart(now, days) {
  return new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
}

export function tankSeries(rows, days, timeOf) {
  const byTime = new Map();
  for (const r of rows) {
    const key = r.date + ' ' + (r.time_str || '').slice(0, 5);
    if (!byTime.has(key)) byTime.set(key, { ms: null, t1: null, t2: null });
    const entry = byTime.get(key);
    const v = Number(r.volume) || 0;
    if (v < 100) continue; // glitch filter (same rule as offload-calc)
    if (r.tank_no === '1') entry.ms = v;
    else if (r.tank_no === '2') entry.t1 = v;
    else if (r.tank_no === '3') entry.t2 = v;
  }
  const sorted = [...byTime.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (!sorted.length) return [];
  const latestMs = timeOf(sorted[sorted.length - 1][0]);
  const cutoff = latestMs - days * 86400000;
  return sorted.filter(([k]) => timeOf(k) >= cutoff);
}

export function shipmentLiters(shipment) {
  return {ms: Number(shipment.petrol_kl) * 1000, hsd: Number(shipment.diesel_kl) * 1000};
}

export function nozzleSummary(rows, ledgerRows) {
  const byDate = {};
  rows.forEach(r => { if (!byDate[r.date]) byDate[r.date] = {}; byDate[r.date][r.nozzle_id] = Number(r.reading); });
  const dates = Object.keys(byDate).sort().reverse();
  const ledgerToday = ledgerRows[0] || {};
  const ledgerYesterday = ledgerRows[1] || {};
  const colMap = { 'NOZ11': 'noz11_reading', 'NOZ15': 'noz15_reading', 'NOZ10': 'noz10_reading', 'NOZ14': 'noz14_reading' };
  // Select a source per day, never substitute OCR for a missing nozzle on a partial IRAS day.
  const todayIras = byDate[dates[0]] || null;
  const yestIras = byDate[dates[1]] || null;
  const todaySrc = todayIras ? 'IRAS' : 'OCR';
  const yestSrc = yestIras ? 'IRAS' : 'OCR';
  const mixed = todaySrc !== yestSrc;
  const readings = Object.fromEntries(Object.keys(colMap).map(nid => {
    const today = todayIras ? (todayIras[nid] != null ? todayIras[nid] : null) : (Number(ledgerToday[colMap[nid]]) || null);
    const yesterday = yestIras ? (yestIras[nid] != null ? yestIras[nid] : null) : (Number(ledgerYesterday[colMap[nid]]) || null);
    const diff = (!mixed && today != null && yesterday != null) ? today - yesterday : null;
    return [nid, {today, yesterday, diff, stale: diff != null && Math.abs(diff) < 0.5}];
  }));
  return {dates, todaySrc, mixed, readings};
}

export function testingFuel(rows) {
  let hsd = 0, ms = 0, lastTime = '';
  const nozzleMap = {};
  rows.forEach(r => {
    const litres = Number(r.quantity) || 0;
    const nid = 'NOZ' + r.nozzle_no;
    nozzleMap[nid] = (nozzleMap[nid] || 0) + litres;
    if (r.product === 'HSD') { hsd += litres; } else { ms += litres; }
    const ts = r.date + 'T' + r.time_str;
    if (ts > lastTime) lastTime = ts;
  });
  return {hsd, ms, total: hsd + ms, lastTime, nozzleMap};
}

export function auditRows(data) {
  return data.filter(r => r.hsd_tank_drop !== 0 || r.ms_tank_drop !== 0);
}

export function reconciliation(rows, tankRows) {
  const levelsByDate = {};
  tankRows.forEach(t => { levelsByDate[t.date] = { ms: Number(t.ms_volume) || 0, t1: Number(t.hsd_t1_volume) || 0, t2: Number(t.hsd_t2_volume) || 0 }; });
  const swingPct = (cur, prev) => cur > 0 && prev > 0 ? Math.abs((cur - prev) / 20000 * 100) : null;
  const thresholdFor = (swing, recentTanker) => {
    const base = swing == null ? 200 : (swing > 40 ? 250 : swing > 10 ? 150 : 40);
    return recentTanker ? Math.max(base, 250) : base;
  };
  return rows.map((r, i) => {
    const cur = levelsByDate[r.shift_date] || {};
    const prev = i > 0 ? (levelsByDate[rows[i-1].shift_date] || {}) : (levelsByDate[r.shift_date] || {});
    const msSwing = swingPct(cur.ms, prev.ms);
    const hsdSwing = Math.max(swingPct(cur.t1, prev.t1) || 0, swingPct(cur.t2, prev.t2) || 0);
    const recentTanker = rows.slice(Math.max(0, i-2), i+1).some(x => x.tanker_day) || r.tanker_day;
    const hsdLim = thresholdFor(hsdSwing, recentTanker);
    const msLim = thresholdFor(msSwing, recentTanker);
    const hsdPct = r.hsd_totalizer ? (r.hsd_gap / r.hsd_totalizer) * 100 : null;
    const msPct = r.ms_totalizer ? (r.ms_gap / r.ms_totalizer) * 100 : null;
    const hsdBad = hsdPct == null ? Math.abs(r.hsd_gap) > hsdLim : Math.abs(hsdPct) > 0.5;
    const msBad = msPct == null ? Math.abs(r.ms_gap) > msLim : Math.abs(msPct) > 0.5;
    return {...r, hsdPct, msPct, hsdBad, msBad,
      hsdStock: r.hsd_tank_drop + r.hsd_tanker, msStock: r.ms_tank_drop + r.ms_tanker};
  });
}
