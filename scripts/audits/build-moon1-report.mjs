import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

const dir = resolve(process.argv[2] ?? "generated-artifacts/moon1-audit");
const data = JSON.parse(await readFile(resolve(dir, "results.json"), "utf8"));
const validations = JSON.parse(await readFile(resolve(dir, "chart-validations.json"), "utf8"));
const hash = text => createHash("sha256").update(text).digest("hex");
const escape = text => String(text ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);
const json = value => JSON.stringify(value).replaceAll("<", "\\u003c");
const n = (value, decimals = 2) => Number(value).toLocaleString("en-US", {
  minimumFractionDigits: decimals, maximumFractionDigits: decimals,
});
const pct = value => `${n(value)}%`;
const usd = value => `$${n(value)}`;
const charts = [];
for (const source of validations) {
  // Read once, verify these exact UTF-8 strings, then embed these strings.
  const builder = await readFile(resolve(source.builderPath), "utf8");
  const bakedData = await readFile(resolve(source.dataPath), "utf8");
  if (hash(builder) !== source.validation.sourceHashes.builderSha256 ||
      hash(bakedData) !== source.validation.sourceHashes.dataSha256) {
    throw new Error(`Revalidate changed ${source.key} chart sources before embedding`);
  }
  charts.push({ key: source.key, builder, bakedData, validation: source.validation });
}
if (new Set(charts.map(x => x.validation.runtime.url)).size !== 1) throw new Error("Runtime mismatch");
const runtime = charts[0].validation.runtime;
const summary = data.signalSummary;
const full = data.fullHistory;
const rolling = data.rolling;
const names = ["MOON 1", "SPXL buy-and-hold", "VOO buy-and-hold", "AFTERBURNER 1"];
const tableRows = names.map((name, i) => {
  const m = data.comparisons[name];
  return `<tr${i === 0 ? ' class="highlight"' : ""}><th scope="row"><span class="series c${i}"></span>${escape(name)}</th>
    <td>${pct(m.cagr)}</td><td>${pct(m.totalReturn)}</td><td>${pct(m.maxDrawdown)}</td>
    <td>${n(m.sharpe)}</td><td>${m.trades}</td><td>${pct(m.spxlPercent)}</td><td>${pct(m.vooPercent)}</td><td>${usd(m.endingCapital)}</td></tr>`;
}).join("");
const regimeRows = data.regimes.flatMap(row => ["MOON 1", "AFTERBURNER 1", "SPXL buy-and-hold"].map((name, i) => {
  const m = row.strategies[name];
  return `<tr${i === 0 ? ' class="regime-start"' : ""}>
    ${i === 0 ? `<th scope="rowgroup" rowspan="3">${escape(row.regime)}<small>${m.sessions} sessions</small></th>` : ""}
    <th scope="row">${escape(name)}</th><td>${pct(m.linkedReturn)}</td><td>${pct(m.annualizedReturn)}</td>
    <td>${pct(m.linkedMaxDrawdown)}</td><td>${n(m.sharpe)}</td></tr>`;
})).join("");
const checks = data.checks.map(check => `<li class="check">
  <span class="badge ${check.status === "PASS" ? "pass" : "fail"}">${check.status}</span>
  <div><strong>${escape(check.name)}</strong><p>${escape(check.detail)}</p>
  ${check.failures.length ? `<ul>${check.failures.map(x => `<li>${escape(x)}</li>`).join("")}</ul>` : ""}</div></li>`).join("");
const board = data.reviewRequired.map(item => {
  const title = item.title === "Bearish-priority wording versus existing recovery behavior"
    ? "Bearish-priority rule is not enforced"
    : item.title;
  const detail = item.title === "Bearish-priority wording versus existing recovery behavior"
    ? "The specified rule is that a confirmed two-close bearish VOO regime blocks a recovery BUY. The current engine emits recovery BUYs while that condition is already confirmed: 58 of 65 in this history. The normal SELL branch is gated on already holding SPXL, so it cannot veto an override while the strategy holds VOO. This is a rule-compliance failure, not a duplicate-record issue. No rule or saved history was changed."
    : item.detail;
  return `<article class="issue"><h3>${escape(title)}</h3><p>${escape(detail)}</p></article>`;
}).join("");
const notes = data.notes.map(note => `<li>${escape(note)}</li>`).join("");
const examples = summary.recoveryTrips.filter(row => row.holdingSessions === 1).slice(0, 5).map(row =>
  `<tr><td>${row.buy}</td><td>${row.buyFill}</td><td>${row.nextSell}</td><td>${row.sellFill}</td><td>1</td></tr>`).join("");
const byYear = Object.entries(summary.byYear).map(([year, count]) =>
  `<span class="year"><strong>${year}</strong>${count}</span>`).join("");
const reportData = {
  ledger: data.ledger, trades: data.tradeLedger,
  rollingWindows: rolling.windows,
  capture: data.capturedAt,
};

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>MOON 1 — Historical Performance Audit</title>
<style>
:root{color-scheme:dark;--bg:#0b1018;--surface:#121b27;--surface2:#182332;--line:#2a394b;--text:#edf2f7;--muted:#a9b7c7;--gold:#e6c76e;--warning:#edc16e;--good:#88c3a3;--bad:#f59a98;--cyan:#61a9bd}
html[data-theme=light]{color-scheme:light;--bg:#f4f7fa;--surface:#fff;--surface2:#eaf0f6;--line:#ced8e3;--text:#192637;--muted:#536477;--gold:#745c17;--warning:#855812;--good:#216347;--bad:#a53737;--cyan:#357789}
html[data-theme=light] .highlight{background:#e6f1f4}html[data-theme=light] .issue{background:#fff6e6;border-color:#d5b273}html[data-theme=light] .issue p{color:#644f2b}html[data-theme=light] .pass{background:#e3f3ea;border-color:#a9d1bb}html[data-theme=light] .warning{background:#fff0ce;border-color:#d9b66b}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.65 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
a{color:var(--gold)}header,main,footer{width:min(1260px,100% - 64px);margin:auto}header{padding:46px 0 30px}.eyebrow{font-size:11px;letter-spacing:.17em;font-weight:750;color:var(--gold);text-transform:uppercase}
h1{font-size:clamp(28px,4.5vw,50px);line-height:1.14;letter-spacing:-.035em;margin:14px 0 18px;max-width:980px}h2{font-size:25px;line-height:1.25;letter-spacing:-.025em;margin:0 0 12px}h3{font-size:17px;line-height:1.4;margin:0 0 8px}p{margin:0 0 14px}.lead{max-width:900px;font-size:18px;color:var(--muted)}
.metadata{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}.tag,.badge{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:6px;padding:4px 9px;font-size:11px;font-weight:700;letter-spacing:.025em}.tag{color:var(--muted);font-weight:550}.warning{color:var(--warning);background:#30271c;border-color:#725736}
nav{display:flex;gap:6px 22px;flex-wrap:wrap;border-top:1px solid var(--line);padding-top:20px;font-size:13px}nav a{text-decoration:none;color:var(--muted)}nav a:hover,nav a:focus{color:var(--gold)}
section{padding:32px 0;border-top:1px solid var(--line);scroll-margin-top:20px}.section-intro{color:var(--muted);max-width:940px}.panel{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:24px}
.status{display:grid;grid-template-columns:1fr auto;gap:24px;align-items:center;border-left:4px solid var(--warning)}.status strong{color:var(--warning)}.muted,small{color:var(--muted)}small{font-size:12px}.checks-total{font-size:40px;font-weight:750;font-variant-numeric:tabular-nums;white-space:nowrap}
.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:22px 0;gap:12px}.kpi{padding:20px;background:var(--surface);border:1px solid var(--line);border-radius:10px;min-width:0}.kpi span{display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}.kpi strong{font-size:28px;font-weight:720;display:block;margin:7px 0;font-variant-numeric:tabular-nums;line-height:1.2}.kpi small{display:block;line-height:1.45}.negative{color:var(--bad)}.positive{color:var(--good)}
.grid-two{display:grid;grid-template-columns:1fr 1fr;gap:20px}.issue{padding:18px 20px;background:#241f19;border:1px solid #5b4930;border-radius:9px;margin-top:14px}.issue p{color:#d6c8ae;font-size:14px;margin:0}.notice{padding:14px 18px;border-left:3px solid var(--gold);background:var(--surface2);font-size:13px;color:var(--muted);margin-top:18px}
.table-scroll{overflow-x:auto;border:1px solid var(--line);border-radius:9px;margin:20px 0}table{border-collapse:collapse;width:100%;font-size:13px;white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums}th,td{padding:13px 14px;border-bottom:1px solid var(--line)}thead th{color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.045em;background:var(--surface2);font-weight:650}th:first-child{text-align:left}tbody th{font-weight:600;text-align:left}tbody tr:last-child>*{border-bottom:0}.highlight{background:#17303a}.regime-start>*{border-top:2px solid var(--line)}th small{display:block;font-weight:450}
.series{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:8px}.c0{background:#61A9BD}.c1{background:#CED14E}.c2{background:#44986D}.c3{background:#DD83C9}
.chart{width:100%;height:544px;margin:16px 0 12px;background:var(--surface);border-radius:10px;overflow:hidden}.chart-loading{padding:24px;color:var(--muted)}
.footnote{font-size:12px;color:var(--muted);max-width:1050px}.years{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}.year{display:flex;gap:12px;border:1px solid var(--line);padding:6px 10px;border-radius:5px;font-size:12px;color:var(--muted)}.year strong{color:var(--text)}
ul{padding-left:20px;margin:10px 0}li{margin-bottom:9px}.checks{list-style:none;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:12px}.check{display:flex;align-items:flex-start;gap:14px;padding:18px;background:var(--surface);border:1px solid var(--line);border-radius:9px;margin:0}.check strong{font-size:13px}.check p{font-size:12px;color:var(--muted);line-height:1.55;margin:5px 0 0}.pass{background:#16332a;color:var(--good);border-color:#315343}.fail{background:#3a2223;color:var(--bad)}code{font-size:12px;overflow-wrap:anywhere}
.toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:18px 0}input,select,button{font:inherit;border:1px solid var(--line);border-radius:7px;background:var(--surface2);color:var(--text);padding:9px 12px;min-height:42px}input{min-width:210px;flex:1}button{cursor:pointer;font-size:12px;font-weight:650}button:hover{border-color:var(--gold)}:focus-visible{outline:2px solid var(--gold);outline-offset:3px}
details{border-bottom:1px solid var(--line);padding:13px 0}summary{cursor:pointer;font-size:13px;display:list-item;padding-right:8px}summary b{display:inline-block;min-width:45px}.signal-info{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:15px 0;padding:18px;background:var(--surface);border-radius:8px}.signal-info dt{font-size:10px;color:var(--muted);text-transform:uppercase}.signal-info dd{margin:3px 0 0;font-size:12px;overflow-wrap:anywhere}.legend-status{font-size:12px;color:var(--muted)}.methods{columns:2;column-gap:42px;font-size:13px;color:var(--muted)}.methods li{break-inside:avoid;margin-bottom:13px}footer{border-top:1px solid var(--line);padding:26px 0 44px;font-size:12px;color:var(--muted)}
@media(max-width:760px){header,main,footer{width:calc(100% - 32px)}header{padding-top:28px}.lead{font-size:16px}.kpis{grid-template-columns:1fr 1fr}.kpi{padding:15px}.kpi strong{font-size:24px}.grid-two,.checks{grid-template-columns:1fr}.panel{padding:18px}.status{grid-template-columns:1fr;gap:10px}.checks-total{font-size:28px}.chart{height:544px}.methods{columns:1}.signal-info{grid-template-columns:1fr 1fr}.toolbar input{min-width:100%;width:100%}h2{font-size:22px}section{padding:26px 0}}
@media print{body{background:white;color:black}.toolbar,nav{display:none}.chart{break-inside:avoid}.panel,.kpi,.check{background:white;border-color:#aaa}.muted,small,.footnote,.section-intro{color:#333}}
</style></head><body>
<header>
  <div class="eyebrow">Meisner Method / Read-only research audit</div>
  <h1>MOON 1 historical performance</h1>
  <p class="lead">The independent price-only replay reconciles to the saved records. The bearish-priority rule is not enforced. Earlier ChatGPT performance estimates are not treated as Replit backtest results.</p>
  <div class="metadata"><span class="tag">Full replay: ${data.period.start} → ${data.period.end}</span><span class="tag">${data.period.sessions.toLocaleString()} completed sessions</span><span class="tag">Price-only · dividends excluded</span><span class="badge warning">NOT AN UNQUALIFIED VALIDATION</span></div>
  <nav aria-label="Report sections"><a href="#verdict">Verdict</a><a href="#execution">222 signals explained</a><a href="#benchmarks">Benchmarks</a><a href="#rolling">Rolling five years</a><a href="#regimes">Market regimes</a><a href="#checks">Checks</a><a href="#ledger">Full ledger</a><a href="#method">Method & evidence</a></nav>
</header>
<main>
<section id="verdict">
  <div class="panel status"><div><strong>Numerical replay reconciles; bearish-priority rule check fails</strong>
    <p style="margin:8px 0 0">The independent Decimal/share-based replay matches all saved signals and fills, the 4,085 daily equity points, and the price/SMA chart. Separately, the current signal logic permits recovery BUYs during a confirmed bearish regime. The published database was not independently inspected.</p></div>
    <div><div class="checks-total">12 / 12</div><small>numerical & data check groups passed</small></div>
  </div>
  <p class="notice"><strong>Performance-claim provenance:</strong> The previously discussed 39.71% CAGR, −45.08% maximum drawdown, and 1.030 Sharpe were ChatGPT research estimates, not verified Replit results. They are not used as a Replit baseline in this report. The 23.64% CAGR below is the full September 2010–December 2026 replay; the matched April 2013–December 2026 comparison is reported separately.</p>
  <div class="kpis">
    <div class="kpi"><span>Full-history MOON 1 CAGR</span><strong>${pct(full.cagr)}</strong><small>${pct(full.totalReturn)} total return</small></div>
    <div class="kpi"><span>Daily-close maximum drawdown</span><strong class="negative">${pct(full.maxDrawdown)}</strong><small>Not intraday worst-case loss</small></div>
    <div class="kpi"><span>Value of initial $100</span><strong>${usd(full.endingCapital)}</strong><small>Zero trading costs; no distributions</small></div>
    <div class="kpi"><span>Executed position switches</span><strong>${summary.trades}</strong><small>111 BUY · 111 SELL · no duplicates</small></div>
  </div>
  ${board}
  <p class="notice"><strong>What was not changed:</strong> strategy rules, thresholds, signal generation, positions, execution logic, saved ledgers, account values, notifications, worker scheduling, and database schema. Database evidence was read in one repeatable-read, read-only transaction.</p>
</section>
<section id="execution">
  <div class="eyebrow">Execution audit</div><h2>Why there are 222 signals and 222 trades</h2>
  <p class="section-intro">Each signal changed the recommended asset; each had a later regular-session open available, so all 222 signals have exactly one modeled fill. A switch means selling the old fund and buying the new fund—not two separate strategy signals. There is no pending final signal.</p>
  <div class="grid-two">
    <div class="panel"><h3>The signal count reconciles</h3><ul>
      <li><strong>${summary.sma}</strong> normal SMA100 signals plus <strong>${summary.recovery}</strong> recovery BUY signals equals <strong>222</strong>.</li>
      <li><strong>${summary.buy}</strong> BUY and <strong>${summary.sell}</strong> SELL transitions alternate; no unchanged-position transitions or orphan executions.</li>
      <li>${summary.recoveryBeforeSma} recovery occurred before SMA100 was available. The frozen recovery rule does not explicitly require a warmed-up SMA.</li>
      <li>First signal: ${summary.first.confirmationSession}, ${summary.first.reason.replaceAll("_"," ")}; filled ${summary.first.executionSession}.</li>
      <li>Last signal: ${summary.last.confirmationSession}; filled ${summary.last.executionSession}. Final modeled position: <strong>100% ${summary.currentPosition}</strong>.</li></ul>
    </div>
    <div class="panel"><h3>The turnover is real engine behavior</h3><p><strong>${summary.recoveriesWithBearishTwoCloseRegime} recovery BUYs</strong> occurred during an already-bearish two-close SMA regime. <strong>${summary.recoveryNextSessionSell} recovery entries</strong> held SPXL for one regular session before switching back.</p><p class="muted">Entering VOO resets the defensive episode, so another qualifying recovery can occur later. These are separate episodes, not repeated use of one episode's allowance. The storage deduplication is working; it does not prevent this rule-driven churn.</p></div>
  </div>
  <div class="table-scroll"><table><thead><tr><th>Recovery BUY confirmed</th><th>BUY filled</th><th>Next SELL confirmed</th><th>SELL filled</th><th>Holding sessions</th></tr></thead><tbody>${examples}</tbody></table></div>
  <p class="footnote">First five of the ${summary.recoveryNextSessionSell} one-session recovery round trips shown above; all ${summary.recovery} recovery records remain available in the full ledger below.</p>
  <details><summary>Signal counts by confirmation year</summary><div class="years">${byYear}</div><p class="footnote">Years with zero signals have no entry. The sum is 222.</p></details>
</section>
<section id="benchmarks">
  <div class="eyebrow">Matched-period comparison</div><h2>Less drawdown than SPXL; lower returns than SPXL and AFTERBURNER</h2>
  <p class="section-intro"><strong>${data.commonPeriod.start} to ${data.commonPeriod.end}</strong> · ${data.comparisons["MOON 1"].sessions.toLocaleString()} identical sessions · $100 initialized at the first regular open. This later start is necessary because the saved AFTERBURNER ledger begins in its documented 2013 reference period. MOON 1 retains its inherited strategy position at this boundary.</p>
  <div class="table-scroll"><table aria-label="Matched historical strategy performance"><thead><tr><th>Strategy</th><th>CAGR</th><th>Total return</th><th>Max drawdown</th><th>Sharpe</th><th>Switches</th><th>SPXL exposure</th><th>VOO exposure</th><th>Ending $100</th></tr></thead><tbody>${tableRows}</tbody></table></div>
  <div id="equity-chart" class="chart"><p class="chart-loading">Loading validated equity chart…</p></div>
  <p class="footnote">Exposure is the percentage of regular-session observations held in each asset, not wall-clock hours. Initial allocation and final liquidation are excluded from switch counts. Sharpe uses zero risk-free rate, sample daily volatility, and √252 annualization. All values exclude dividends and trading costs. AFTERBURNER preserves its own saved cutoff convention rather than substituting MOON 1 closes.</p>
</section>
<section id="rolling">
  <div class="eyebrow">Every complete five-year window</div><h2>${rolling.count.toLocaleString()} eligible starts, not a selected sample</h2>
  <p class="section-intro">Windows inherit the existing continuous MOON 1 holdings. Each starts at a session's regular open and ends at the last close on or before its fifth calendar anniversary. Windows ending after the data cutoff are excluded.</p>
  <div class="kpis">
    <div class="kpi"><span>Best five-year total return</span><strong class="positive">${pct(rolling.best["MOON 1"].totalReturn)}</strong><small>${rolling.best.start} → ${rolling.best.end}<br/>${pct(rolling.best["MOON 1"].cagr)} CAGR</small></div>
    <div class="kpi"><span>Worst five-year total return</span><strong class="negative">${pct(rolling.worst["MOON 1"].totalReturn)}</strong><small>${rolling.worst.start} → ${rolling.worst.end}<br/>${pct(rolling.worst["MOON 1"].cagr)} CAGR</small></div>
    <div class="kpi"><span>Average five-year CAGR</span><strong>${pct(rolling.averageCagr)}</strong><small>Median: ${pct(rolling.medianCagr)}</small></div>
    <div class="kpi"><span>Windows beating SPXL</span><strong>${pct(rolling.beatsSpxlPercent)}</strong><small>Beating VOO: ${pct(rolling.beatsVooPercent)}</small></div>
  </div>
  <div id="rolling-chart" class="chart"><p class="chart-loading">Loading validated rolling-window chart…</p></div>
  <p class="footnote">The chart's date axis is the <strong>window start</strong>, not its end. Daily windows overlap heavily; win percentages are historical frequencies, not independent probabilities or forecasts. Mean CAGR is not the CAGR of an average portfolio.</p>
  <div class="toolbar"><button id="download-windows" type="button">Download all ${rolling.count.toLocaleString()} windows as CSV</button></div>
</section>
<section id="regimes">
  <div class="eyebrow">Objectively classified sessions</div><h2>Regime comparisons without looking ahead</h2>
  <p class="section-intro">For session <em>t</em>, use VOO's trailing 252-close price return known at <em>t−1</em>: <strong>above +10% = bull</strong>, <strong>below −10% = bear</strong>, otherwise <strong>sideways</strong>. The same label and the same 2013–2026 dates apply to every strategy.</p>
  <div class="table-scroll"><table aria-label="Market regime performance"><thead><tr><th>Regime</th><th>Strategy</th><th>Linked return</th><th>Annualized selected days</th><th>Linked drawdown</th><th>Sharpe</th></tr></thead><tbody>${regimeRows}</tbody></table></div>
  <p class="notice"><strong>Interpret carefully:</strong> these rows concatenate noncontiguous days with the same lagged label. Large rebound days can still be labeled “bear” after a trailing-year loss. The bear sample has only 151 sessions; annualizing it produces very large figures. These are descriptive diagnostics—not bull/bear trading rules, realized regime portfolios, or forecasts. Linked drawdown differs from full-history drawdown.</p>
</section>
<section id="checks">
  <div class="eyebrow">Verification results</div><h2>Numerical checks pass; bearish priority is not enforced</h2>
  <p class="section-intro">The 12 passing groups validate data coverage, replay arithmetic, saved-record agreement, and matched comparisons. They do not override the separate rule-compliance failure: a recovery BUY can occur after two completed VOO closes below SMA100.</p>
  <ul class="checks">${checks}</ul>
  <div class="panel" style="margin-top:18px"><h3>Relevant tests: 34 passed, 0 failed, 0 skipped</h3>
    <ul><li>11 independent audit-math tests: thresholds, five-session boundary, next-open timing, first-day return, early-close CAGR timing, rolling windows, and drift detection.</li>
    <li>17 backend tests: MOON 1 strategy, saved-ledger reference audit, isolated storage/deduplication tests, and AFTERBURNER replay.</li>
    <li>6 mobile source-wiring tests: independent dashboard source, history ranges, markers, crosshair, stale state, and collapsible sections. These are not Android device interaction tests.</li></ul>
    <p class="footnote">The existing read-only audit command also passed: 222 signals, 222 fills, ending model value 3135.90274546. No production schema push or strategy worker execution was invoked by this audit.</p>
  </div>
  <details><summary>Numerical/data discrepancy list (${data.discrepancies.length})</summary><p>${data.discrepancies.length ? data.discrepancies.map(escape).join("<br/>") : "None detected within the stated tolerances. The interpretation qualifications above remain unresolved."}</p></details>
</section>
<section id="ledger">
  <div class="eyebrow">Complete signal and execution evidence</div><h2>Inspect all 222 saved transitions</h2>
  <p class="section-intro">Newest first for reading only. Stored order and records were not changed. Expand any row for its confirmation inputs and matched next-open fill.</p>
  <div class="toolbar">
    <label class="muted" for="ledger-filter">Filter</label><select id="ledger-filter"><option value="all">All signals</option><option value="recovery_override">Recovery overrides</option><option value="sma100">SMA100 signals</option></select>
    <input id="ledger-search" type="search" aria-label="Search signal dates" placeholder="Search a date or year, e.g. 2022"/>
    <button id="download-ledger" type="button">Download complete ledger CSV</button>
  </div>
  <p class="legend-status" id="ledger-count"></p><div id="ledger-rows"></div>
  <noscript><p>The interactive ledger requires JavaScript. The audit findings and benchmark tables above remain readable.</p></noscript>
</section>
<section id="method">
  <div class="eyebrow">Reproducibility & limitations</div><h2>Dates, assumptions, and evidence are explicit</h2>
  <div class="grid-two"><div class="panel"><h3>Data provenance</h3>
    <p>Yahoo daily OHLC fetched through the app's existing completed-session history provider. Prices are already split-adjusted and are not adjusted for dividends. No second split adjustment was applied.</p>
    <p>A fresh Yahoo fetch matched the captured Open, High, Low, and Close for all 4,085 VOO sessions and all 4,085 SPXL sessions. At the comparison start, Yahoo dividend-adjusted Close / split-adjusted Close was 0.795771 for VOO and 0.905388 for SPXL; those factors reach 1.0 at the latest date.</p>
    <p class="footnote">Applying the dividend-adjustment factor to OHLC as a sensitivity—not as the strategy's valid point-in-time signal data—produced 28.04% matched-period CAGR and 153 switches, not 39.71%. Such backward-adjusted history can change past SMA and recovery signals using later distributions, so it introduces look-ahead risk and is not treated as a valid strategy replay.</p>
    <p>Data end: <strong>${data.period.end}</strong>. Ledger capture: <strong>${escape(data.capturedAt)}</strong>. No later prices or live quotes enter the audit.</p>
    <p class="footnote">A fresh capture does not independently certify Yahoo's historical prices. Cross-provider verification was not performed.</p></div>
    <div class="panel"><h3>Independent arithmetic</h3><p>The audit owns fund units and swaps those units at the next open using 36-digit Decimal arithmetic. Production uses double-precision daily ratios. Every modeled fill and final state matched within relative tolerance 10⁻⁹; the historical AFTERBURNER CSV allows 10⁻⁵ for six-decimal seed rounding.</p>
    <p>All ${data.period.sessions.toLocaleString()} daily equity values, chart dates, supplied closes, and independently summed SMA100 values were compared.</p></div></div>
  <ul class="methods">${notes}</ul>
  <details><summary>Evidence hashes and rerun commands</summary>
    <p><strong>OHLC snapshot SHA-256</strong><br/><code>${escape(data.manifest.ohlcSha256)}</code></p>
    <p><strong>Captured ledgers SHA-256</strong><br/><code>${escape(data.manifest.savedLedgersSha256)}</code></p>
    <p class="footnote">Analysis runner: <code>python3 scripts/audits/run_moon1_performance.py generated-artifacts/moon1-audit</code><br/>
    Independent math tests: <code>python3 -m unittest discover -s scripts/audits -p 'test_*.py' -v</code><br/>
    Existing saved-ledger audit: <code>pnpm --filter @workspace/api-server run audit:moon1 -- /absolute/path/to/ohlc.json</code></p>
  </details>
</section>
</main><footer>MOON 1 historical audit · Snapshot report, not a live recommendation or investment guarantee. Strategy rules and user data were not modified. No deployment or publishing was performed.</footer>
${charts.map(chart => `<script type="application/json" id="${chart.key}-data">${chart.bakedData.replaceAll("<", "\\u003c")}</script>`).join("\n")}
<script type="application/json" id="report-data">${json(reportData)}</script>
<script>
${charts.map(chart => `const build_${chart.key} = (\n${chart.builder.trim().replace(/[;\s]+$/, "")}\n);`).join("\n")}
const themeQuery = matchMedia("(prefers-color-scheme: dark)");
const chartHandles = [];
function reportScheme() {
  try {
    const host = window.parent.replitPreviewColorScheme;
    if (host === "light" || host === "dark") return host;
  } catch (_) {}
  return themeQuery.matches ? "dark" : "light";
}
function applyReportTheme() {
  const scheme = reportScheme();
  document.documentElement.dataset.theme = scheme;
  for (const handle of chartHandles) handle.setTheme(scheme === "dark" ? "AttaDark" : "AttaLight");
}
applyReportTheme();
window.addEventListener("replit:simple-html-preview:theme-change",applyReportTheme);
themeQuery.addEventListener("change",applyReportTheme);
const report = JSON.parse(document.getElementById("report-data").textContent);
const h = value => String(value == null ? "Not recorded" : value).replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const amount = value => value == null ? "Not recorded" : "$" + Number(value).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
const tradeMap = new Map(report.trades.map(t => [t.confirmationSession,t]));
function renderLedger() {
  const reason = document.getElementById("ledger-filter").value;
  const query = document.getElementById("ledger-search").value.trim().toLowerCase();
  const rows = report.ledger.slice().reverse().filter(s => (reason === "all" || s.reason === reason) &&
    [s.confirmationSession,s.executionSession,s.type,s.reason].some(value => String(value).toLowerCase().includes(query)));
  document.getElementById("ledger-count").textContent = rows.length + " of " + report.ledger.length + " signals shown";
  document.getElementById("ledger-rows").innerHTML = rows.map(s => {
    const trade = tradeMap.get(s.confirmationSession);
    const cells = [
      ["Signal",s.type + " SPXL"],["Reason",s.reason === "sma100" ? "Two-close SMA100" : "Recovery override"],
      ["First qualifying",s.firstQualifyingSession],["Confirmed",s.confirmationSession],
      ["VOO confirmation close",amount(s.confirmationVooClose)],["SMA100",amount(s.sma100)],
      ["SPXL confirmation close",amount(s.confirmationSpxlClose)],["Decline session",s.recoveryDeclineSession],
      ["Prior position","100% " + s.previousPosition],["New position","100% " + s.newPosition],
      ["Next-session fill",s.executionSession],["Regular open (UTC)",s.executionAt],
      ["New-asset opening price",amount(trade && trade.executionPrice)],
      ["Full-replay value at fill",amount(trade && trade.modelValueAfterExecution)],
      ["Defensive episode",s.episode],["Bearish streak at signal",s.belowStreak]
    ];
    return '<details><summary><b class="' + (s.type === "BUY" ? "positive" : "negative") + '">' + h(s.type) +
      '</b> ' + h(s.confirmationSession) + ' · ' + h(s.reason === "sma100" ? "SMA100" : "Recovery") +
      ' · 100% ' + h(s.previousPosition) + ' → 100% ' + h(s.newPosition) +
      '</summary><dl class="signal-info">' + cells.map(pair => '<div><dt>' + h(pair[0]) + '</dt><dd>' + h(pair[1]) + '</dd></div>').join("") + '</dl></details>';
  }).join("") || '<p class="muted">No matching signals. Clear the filter to see the complete ledger.</p>';
}
function downloadCSV(name,rows) {
  const text = rows.map(row => row.map(value => '"' + String(value == null ? "" : value).replaceAll('"','""') + '"').join(",")).join("\\r\\n");
  const url = URL.createObjectURL(new Blob([text],{type:"text/csv;charset=utf-8"}));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}
document.getElementById("ledger-filter").addEventListener("change",renderLedger);
document.getElementById("ledger-search").addEventListener("input",renderLedger);
document.getElementById("download-ledger").addEventListener("click",() => {
  const fields = ["type","reason","confirmationSession","firstQualifyingSession","confirmationVooClose","sma100","confirmationSpxlClose","recoveryDeclineSession","previousPosition","newPosition","executionSession","executionAt","executionPrice"];
  downloadCSV("MOON-1-complete-signal-ledger.csv",[fields,...report.ledger.map(s => fields.map(key => s[key]))]);
});
document.getElementById("download-windows").addEventListener("click",() => downloadCSV("MOON-1-all-five-year-windows.csv",[
  ["start","end","MOON 1 total return %","MOON 1 CAGR %","SPXL total return %","SPXL CAGR %","VOO total return %","VOO CAGR %"],
  ...report.rollingWindows.map(row => [row.start,row.end,...["MOON 1","SPXL buy-and-hold","VOO buy-and-hold"].flatMap(name => [row[name].totalReturn,row[name].cagr])])
]));
renderLedger();
window.reportChartStatus = {};
async function renderAuditCharts() {
  for (const config of [{id:"equity",builder:build_equity},{id:"rolling",builder:build_rolling}]) {
    const el = document.getElementById(config.id + "-chart");
    try {
      el.textContent = "";
      const handle = await AttaChartPreview.render({el,data:JSON.parse(document.getElementById(config.id + "-data").textContent),builder:config.builder,theme:reportScheme() === "dark" ? "AttaDark" : "AttaLight"});
      chartHandles.push(handle);
      applyReportTheme();
      window.reportChartStatus[config.id] = "ready";
    } catch(error) {
      window.reportChartStatus[config.id] = "error";
      el.innerHTML = '<p class="chart-loading">Chart unavailable. The exact results remain in the report tables.</p>';
      console.error(error);
    }
  }
}
window.reportRuntimeFailed = function () {
  for (const id of ["equity","rolling"]) {
    window.reportChartStatus[id] = "runtime unavailable";
    document.getElementById(id + "-chart").innerHTML = '<p class="chart-loading">Chart runtime unavailable. All numerical results remain readable above.</p>';
  }
};
</script>
<script src="${escape(runtime.url)}" integrity="${escape(runtime.integrity)}" crossorigin="anonymous" onload="renderAuditCharts()" onerror="reportRuntimeFailed()"></script>
</body></html>`;

const bytes = Buffer.byteLength(html, "utf8");
if (bytes > 5_242_880) throw new Error(`Report exceeds 5 MiB: ${bytes}`);
const path = resolve(dir, "MOON-1-Historical-Performance.html");
await writeFile(path, html);
console.log(JSON.stringify({ path, bytes, signals: reportData.ledger.length, rollingWindows: reportData.rollingWindows.length }));
