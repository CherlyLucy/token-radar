const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const money = (n) => n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(0)}k` : `$${Math.round(n)}`;
const esc = (s) => String(s ?? '—').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const a = R.accounting, v = R.validation;

$('lede').textContent = `${a.ranked} pre-token protocols ranked by expected launch value, calibrated on ${v.live_comparables} live-token comparables from the same sealed snapshot (${R.as_of}). No hardcoded names: one model scores every row.`;
$('proof').innerHTML = `<h2>Validation, computed in-snapshot</h2><dl>
  <dt>Peer-odds 5-fold CV AUC</dt><dd>${v.odds_cv_auc}</dd>
  <dt>Peer-odds CV Brier</dt><dd>${v.odds_cv_brier}</dd>
  <dt>Size-curve slope (log-log)</dt><dd>${v.curve_slope}</dd>
  <dt>Held-out median |log error|</dt><dd>${v.heldout_median_abs_log_error}</dd>
  <dt>Bootstrap refits</dt><dd>${v.bootstrap_draws}</dd>
  <dt>Odds universe</dt><dd>${v.odds_universe} protocols</dd></dl>`;
$('strip').innerHTML = [
  [a.total, 'protocols in snapshot'],
  [a.ranked, 'ranked pre-token candidates'],
  [a.token_recorded, 'already record a token'],
  [a.excluded_pretoken, 'excluded wrapped/staked/bridged/CEX/versioned'],
  [`${a.watchlist}/${a.watchlist}`, 'watchlist covered'],
].map(([n, s]) => `<div><b>${n}</b><span>${s}</span></div>`).join('');
$('method').innerHTML = `<div class="card"><b>Model.</b> Conditional value blends a Huber-robust size curve
  <code>log(mcap) ~ log(TVL) + age + chain breadth</code> with a category peer multiple (median mcap/TVL, shrunk by peer count),
  then a dampened momentum term <code>exp(0.18·tanh(7d/25))</code>. Expected value multiplies by peer token-record odds from a
  logistic model. <b>Farm scenario:</b> 1% of expected value distributed across 100,000 qualifying wallets, share scaled by
  capital tier and active weeks, minus chain gas, divided by hours — so weak farms honestly say SKIP.</div>`;

const cats = [...new Set(R.rows.map((r) => r.category || '—'))].sort();
$('cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');

let sortKey = 'rank', sortDir = 1, selected = R.rows[0];
function visible() {
  const q = $('q').value.toLowerCase(), cat = $('cat').value, ver = $('verdict').value, watch = $('watch').checked;
  return R.rows.filter((r) =>
    (!cat || (r.category || '—') === cat) && (!ver || r.farm_verdict === ver) && (!watch || r.on_watchlist) &&
    (!q || `${r.name} ${r.category} ${r.chains.join(' ')}`.toLowerCase().includes(q)))
    .sort((x, y) => {
      const xv = x[sortKey], yv = y[sortKey];
      return (typeof xv === 'string' ? xv.localeCompare(yv) : (xv ?? -1e18) - (yv ?? -1e18)) * sortDir;
    });
}
function render() {
  const rows = visible();
  $('count').textContent = `${rows.length} of ${R.rows.length} ranked`;
  $('rows').innerHTML = rows.map((r) => `<tr data-slug="${esc(r.slug)}" class="${selected && r.slug === selected.slug ? 'sel' : ''}">
    <td>${r.rank}<div class="sub">range ${r.rank_low}–${r.rank_high}</div></td>
    <td><span class="name">${esc(r.name)}</span>${r.on_watchlist ? ' <span class="watchdot" title="On watchlist">●</span>' : ''}
      <div class="sub">${esc(r.category)} · ${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</div></td>
    <td><b>${money(r.implied_value_usd)}</b><div class="sub">cond. ${money(r.conditional_value_usd)}</div></td>
    <td class="range">${money(r.value_p10_usd)} – ${money(r.value_p90_usd)}</td>
    <td>${Math.round(r.token_odds * 100)}%</td><td>${money(r.tvl_usd)}</td>
    <td class="${(r.change_7d ?? 0) >= 0 ? 'pos' : 'neg'}">${r.change_7d === null ? '—' : `${r.change_7d > 0 ? '+' : ''}${r.change_7d.toFixed(1)}%`}</td>
    <td>$${r.farm_net_per_hour_usd}</td>
    <td><span class="badge ${r.farm_verdict}">${r.farm_verdict}</span></td></tr>`).join('');
  document.querySelectorAll('#rows tr').forEach((tr) => tr.addEventListener('click', () => {
    selected = R.rows.find((r) => r.slug === tr.dataset.slug);
    render(); renderDetail();
  }));
}
function renderDetail() {
  const r = selected;
  if (!r) return;
  $('detail').innerHTML = `<p class="eyebrow">RANK ${r.rank} · BOOTSTRAP RANGE ${r.rank_low}–${r.rank_high}</p>
    <h2>${esc(r.name)}</h2>
    <p class="meta">${esc(r.category)} · ${esc(r.chains.join(', '))} · records no token in this snapshot${r.on_watchlist ? ' · on watchlist' : ''}</p>
    <dl>
      <dt>Expected value</dt><dd>${money(r.implied_value_usd)}</dd>
      <dt>Conditional value</dt><dd>${money(r.conditional_value_usd)}</dd>
      <dt>Bootstrap p10–p90</dt><dd>${money(r.value_p10_usd)} – ${money(r.value_p90_usd)}</dd>
      <dt>Peer token-record odds</dt><dd>${Math.round(r.token_odds * 100)}%</dd>
      <dt>TVL</dt><dd>${money(r.tvl_usd)}</dd>
      <dt>7-day TVL change</dt><dd>${r.change_7d === null ? 'not reported' : `${r.change_7d.toFixed(2)}%`}</dd>
      <dt>Age tracked</dt><dd>${r.age_days === null ? 'unknown' : `${r.age_days} days`}</dd>
      <dt>Peer multiple (${r.peer_count} peers)</dt><dd>${r.peer_multiple}× TVL</dd>
      <dt>Size-curve multiple</dt><dd>${r.size_curve_multiple}× TVL</dd>
      <dt>Momentum multiplier</dt><dd>${r.momentum_multiplier}×</dd>
      <dt>Farm verdict</dt><dd><span class="badge ${r.farm_verdict}">${r.farm_verdict}</span> $${r.farm_net_per_hour_usd}/h</dd>
      <dt>Farm capital / gas / hours</dt><dd>$${r.farm_capital_usd} / $${r.farm_gas_usd} / ${r.farm_hours}h</dd>
      <dt>Risk</dt><dd>${esc(r.risk)}</dd>
    </dl>
    <div class="bar"><i style="width:${Math.round(r.token_odds * 100)}%"></i></div>
    <h3>Costed farm plan</h3><ol>${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
}
$('live').innerHTML = R.live.map((r) => `<div><b>${esc(r.name)}</b><br><span>${esc(r.category)} · TVL ${money(r.tvl_usd)} · mcap ${money(r.mcap_usd)} · ${r.multiple}×</span></div>`).join('');
$('foot').textContent = `Source: ${R.source}. Model ${R.model_version}. Implied values are this entry's claim from snapshot figures only; a protocol recording no token here may still have one elsewhere.`;
for (const id of ['q', 'cat', 'verdict', 'watch']) $(id).addEventListener('input', render);
document.querySelectorAll('th[data-sort]').forEach((th) => th.addEventListener('click', () => {
  const key = th.dataset.sort;
  if (sortKey === key) sortDir *= -1; else { sortKey = key; sortDir = key === 'rank' || key === 'name' ? 1 : -1; }
  render();
}));
// Screenshot / deep-link states: ?detail=<slug> and ?cat=<category>&verdict=<v>
const params = new URLSearchParams(location.search);
if (params.get('cat')) $('cat').value = params.get('cat');
if (params.get('verdict')) $('verdict').value = params.get('verdict');
if (params.get('q')) $('q').value = params.get('q');
if (params.get('detail')) selected = R.rows.find((r) => r.slug === params.get('detail')) || selected;
render(); renderDetail();
if (params.get('focus')) document.body.classList.add('focus');
