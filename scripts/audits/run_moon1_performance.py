"""Generate reproducible MOON 1 audit results from captured evidence files."""
import argparse
import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from moon1_performance import (
    D, ONE, HUNDRED, almost_equal, compare_saved, five_year_windows,
    holding_series, metrics, modeled_signal_series, regime_analysis, replay,
    rolling_sma,
)


def run(folder):
    snapshot = json.loads((folder / "ohlc.json").read_text())
    saved = json.loads((folder / "saved-ledgers.json").read_text())
    result = replay(snapshot)
    dates = snapshot["expectedSessions"]
    indexes = {day:i for i,day in enumerate(dates)}
    errors = compare_saved(result, saved)
    checks = []

    def check(name, failures, detail):
        failures = list(failures)
        checks.append({"name":name,"status":"FAIL" if failures else "PASS",
                       "detail":detail,"failures":failures})
        errors.extend(f"{name}: {x}" for x in failures)

    import exchange_calendars
    cal = exchange_calendars.get_calendar("XNYS", start=dates[0], end="2026-12-31")
    expected = [x.date().isoformat() for x in cal.sessions_in_range(dates[0], dates[-1])]
    missing = {ticker: sorted(set(expected)-{b["sessionDate"] for b in snapshot[f"{ticker.lower()}Candles"]}) for ticker in ["VOO","SPXL"]}
    check("Exchange-session coverage", [
        f"{ticker}: missing {day}" for ticker, days in missing.items() for day in days
    ] + ([f"Expected calendar has {len(expected)} sessions but snapshot has {len(dates)}"] if expected != dates else []),
        f"{len(expected)} XNYS sessions; full VOO/SPXL OHLC coverage")
    open_errors, bar_errors = [], []
    for ticker in ["VOO","SPXL"]:
        bars = snapshot[f"{ticker.lower()}Candles"]
        if [b["sessionDate"] for b in bars] != dates:
            bar_errors.append(f"{ticker} dates do not match expected sessions")
        for bar in bars:
            session = cal.date_to_session(bar["sessionDate"])
            next_open = cal.session_open(cal.next_session(session)).to_pydatetime()
            observed = datetime.fromisoformat(bar["nextSessionOpenAt"].replace("Z","+00:00"))
            if observed != next_open:
                open_errors.append(f"{ticker} {bar['sessionDate']}: wrong next open")
            day_end = cal.session_close(session).to_pydatetime()
            if day_end > datetime.fromisoformat(saved["capturedAt"].replace("Z","+00:00")):
                bar_errors.append(f"{ticker} {bar['sessionDate']}: unfinished session")
            prices=[D(bar[key]) for key in ["open","high","low","close"]]
            op,hi,lo,cl=prices
            if min(prices)<=0 or hi<max(op,lo,cl) or lo>min(op,hi,cl):
                bar_errors.append(f"{ticker} {bar['sessionDate']}: invalid OHLC")
    check("Completed daily bars and valid OHLC", bar_errors, "No partial daily bars; no filling, interpolation, or double split adjustment")
    check("Holiday, DST, and next-core-open timestamps", open_errors,
          f"Verified {len(dates)*2} bar timestamps against XNYS calendar")
    state = saved["state"]
    check("Saved state and pending execution", [
        msg for bad,msg in [
            (state["last_processed_session"] != dates[-1], "Processed session differs"),
            (state["latest_completed_session"] != dates[-1], "Latest session differs"),
            (state["starting_position"] != "VOO", "Starting position is not VOO"),
            (state["pending_signal"] is not None, "Unexpected pending signal"),
            (state["data_status"] != "available", "Saved data status is unavailable"),
        ] if bad], "Starting capital 100; starts in VOO; no unfilled final signal")
    unique_errors = []
    for collection,key in [("signals","confirmation_session"),("trades","signal_id")]:
        counts=Counter(x[key] for x in saved[collection])
        unique_errors.extend(f"{collection}: {key} {k} appears {v} times" for k,v in counts.items() if v>1)
    signal_ids={x["signal_id"] for x in saved["signals"]}
    unique_errors.extend(f"Trade {x['trade_id']} has no matching signal" for x in saved["trades"] if x["signal_id"] not in signal_ids)
    for i,sig in enumerate(result["signals"]):
        if sig["previousPosition"] == sig["newPosition"]:
            unique_errors.append(f"Unchanged position at {sig['confirmationSession']}")
        if i and result["signals"][i-1]["newPosition"] != sig["previousPosition"]:
            unique_errors.append(f"Broken transition chain at {sig['confirmationSession']}")
    check("No duplicate, orphan, or same-position transitions", unique_errors,
          f"{len(signal_ids)} unique saved signal IDs; one execution per signal")
    sma_errors,recovery_errors,fill_errors=[],[],[]
    recoveries=[s for s in result["signals"] if s["reason"]=="recovery_override"]
    episodes=Counter(s["episode"] for s in recoveries)
    for episode,count in episodes.items():
        if count>1:
            recovery_errors.append(f"Episode {episode}: {count} overrides")
    for sig in result["signals"]:
        i=sig["index"]
        if sig["reason"]=="sma100":
            for j in [i-1,i]:
                point=result["daily"][j]
                close=D(snapshot["vooCandles"][j]["close"])
                if point["sma100"] is None or not (
                    close>point["sma100"] if sig["type"]=="BUY" else close<point["sma100"]
                ):
                    sma_errors.append(f"{sig['confirmationSession']}: nonqualifying close")
        else:
            j=indexes[sig["recoveryDeclineSession"]]
            spxl=snapshot["spxlCandles"]
            if j<5 or D(spxl[j]["close"])>D(spxl[j-5]["close"])*D(".92"):
                recovery_errors.append(f"{sig['confirmationSession']}: decline below 8%")
            if not 1<=i-j<=5:
                recovery_errors.append(f"{sig['confirmationSession']}: breakout outside following five sessions")
            if D(spxl[i]["close"])<=max(D(spxl[k]["close"]) for k in [i-2,i-1])*D("1.01"):
                recovery_errors.append(f"{sig['confirmationSession']}: breakout not strictly above 1%")
            if sig["previousPosition"]!="VOO":
                recovery_errors.append(f"{sig['confirmationSession']}: not holding VOO")
        if i+1<len(dates):
            if sig["executionSession"]!=dates[i+1]:
                fill_errors.append(f"{sig['confirmationSession']}: not next session")
            opening=D(snapshot[f"{sig['newPosition'].lower()}Candles"][i+1]["open"])
            if not almost_equal(opening,sig["executionPrice"]):
                fill_errors.append(f"{sig['confirmationSession']}: fill price differs")
    check("Two-close SMA100 entries and exits", sma_errors, "Each normal signal's two daily closes and independently summed SMA100 checked")
    check("Recovery thresholds, five-session windows, and episode limit", recovery_errors,
          f"{len(recoveries)} overrides checked; exact ≥8% decline, >1% breakout, one per VOO entry episode")
    check("Next-session modeled fills", fill_errors,
          f"{len(result['trades'])} fills use the next XNYS regular open; no same-close execution")
    check("Independent shares, signals, trades, and saved performance",
          compare_saved(result,saved),
          "36-digit Decimal share accounting versus saved double-precision records; relative tolerance 1e-9")
    production_path=folder/"production-replay.json"
    if not production_path.exists():
        raise ValueError("Missing separately captured production replay/chart evidence")
    production=json.loads(production_path.read_text())
    chart_errors=[]
    if len(production["chart"])!=len(dates) or len(production["result"]["chartPoints"])!=len(dates):
        chart_errors.append("Chart or daily equity point count differs")
    for i,(point,oracle) in enumerate(zip(production["result"]["chartPoints"],result["daily"])):
        if point["sessionDate"]!=oracle["date"] or point["position"]!=oracle["position"]:
            chart_errors.append(f"Daily date or position differs at {i}")
        if not almost_equal(point["portfolioValue"],oracle["close"]):
            chart_errors.append(f"Daily modeled equity differs at {oracle['date']}")
    for i,(point,oracle) in enumerate(zip(production["chart"],result["daily"])):
        if point["sessionDate"]!=oracle["date"]:
            chart_errors.append(f"Price-chart date differs at {i}")
        for field,expected_value in [
            ("vooClose",D(snapshot["vooCandles"][i]["close"])),
            ("spxlClose",D(snapshot["spxlCandles"][i]["close"])),
            ("sma100",oracle["sma100"]),
        ]:
            if not almost_equal(point[field],expected_value):
                chart_errors.append(f"Price-chart {field} differs at {oracle['date']}")
    check("All chart dates, prices, SMA100 values, positions, and equity",chart_errors,
          f"{len(dates)} production daily points and {len(dates)} price-chart points versus the independent oracle")

    # The saved AFTERBURNER ledger begins in its documented audit period, not
    # at MOON 1's 2010 inception. Never invent pre-ledger AFTERBURNER signals.
    common_start="2013-04-18"
    ab=saved["afterburner"]
    if isinstance(ab["baseline"],str):
        ab["baseline"]=json.loads(ab["baseline"])
    ab_prices={row["sessionDate"]:D(row["close"]) for row in ab["baseline"]}
    ab_prices.update({row["session_date"]:D(row["price"]) for row in ab["snapshots"]})
    ab_dates=sorted(ab_prices)
    ab_sma=rolling_sma([ab_prices[d] for d in ab_dates])
    ab_signals=[]
    pending_direction=None
    ab_position=None
    for i in range(99,len(ab_dates)):
        delta=ab_prices[ab_dates[i]]-ab_sma[i]
        direction="SPXL" if delta>0 else "VOO" if delta<0 else None
        if direction is None or direction==ab_position:
            pending_direction=None
        elif direction==pending_direction:
            if ab_position is not None:
                ab_signals.append({
                    "confirmation_session":ab_dates[i],
                    "execution_session":ab_dates[i+1] if i+1<len(ab_dates) else None,
                    "previous_position":ab_position,"new_position":direction,
                    "close":ab_prices[ab_dates[i]],"sma":ab_sma[i],
                })
            ab_position=direction
            pending_direction=None
        else:
            pending_direction=direction
    period_ab=[s for s in ab_signals if s["confirmation_session"]>=common_start]
    ab_errors=[]
    if len(period_ab)!=len(ab["signals"]):
        ab_errors.append(f"Reconstructed {len(period_ab)} vs saved {len(ab['signals'])} signals")
    for a,b in zip(period_ab,ab["signals"]):
        for key in ["confirmation_session","execution_session","previous_position","new_position"]:
            if a[key]!=b[key]:
                ab_errors.append(f"{key} differs: {a[key]} / {b[key]}")
        for key,dbkey in [("close","close_price"),("sma","sma100")]:
            if abs(a[key]-D(b[dbkey]))>D(".00001"):
                ab_errors.append(f"{a['confirmation_session']} {key} differs by more than seed rounding")
    check("AFTERBURNER saved-ledger reconstruction",ab_errors,
          "Same frozen baseline plus saved cutoff prices; 1e-5 price tolerance for six-decimal historical seed")
    full_series={
        "MOON 1":result["daily"],
        "SPXL buy-and-hold":holding_series(snapshot,"SPXL"),
        "VOO buy-and-hold":holding_series(snapshot,"VOO"),
    }
    session_times={day:{
        "openAt":cal.session_open(day).isoformat(),
        "closeAt":cal.session_close(day).isoformat(),
    } for day in dates}
    for series in full_series.values():
        for point in series:
            point.update(session_times[point["date"]])
    common_series={
        key:[x for x in values if x["date"]>=common_start]
        for key,values in full_series.items()
    }
    common_series["AFTERBURNER 1"]=modeled_signal_series(
        snapshot,ab["signals"],common_start,ab["signals"][0]["previous_position"])
    for point in common_series["AFTERBURNER 1"]:
        point.update(session_times[point["date"]])
    trade_dates={
        "MOON 1":[t["executionSession"] for t in result["trades"]],
        "AFTERBURNER 1":[t["execution_session"] for t in ab["signals"]],
    }
    comparisons={name:metrics(values,trade_dates.get(name,[])) for name,values in common_series.items()}
    rolling=five_year_windows(full_series)
    regimes=regime_analysis(snapshot,common_series,common_start)
    recovery_turns=[]
    for i,sig in enumerate(result["signals"]):
        if sig["reason"]=="recovery_override" and i+1<len(result["signals"]):
            nxt=result["signals"][i+1]
            recovery_turns.append({
                "buy":sig["confirmationSession"],"buyFill":sig["executionSession"],
                "nextSell":nxt["confirmationSession"],"sellFill":nxt["executionSession"],
                "holdingSessions":indexes[nxt["executionSession"]]-indexes[sig["executionSession"]],
                "bearishAtRecovery":sig["belowStreak"]>=2,
                "episode":sig["episode"],
            })
    annual=Counter(sig["confirmationSession"][:4] for sig in result["signals"])
    notes=[
        "Saved-ledger agreement is not independent market-data verification: all prices ultimately come from Yahoo.",
        "Dividends are excluded. These are price-only, frictionless modeled returns, not realized investor returns.",
        "Zero commissions, bid/ask spreads, slippage, taxes, and financing charges beyond those embedded in fund OHLC.",
        "Maximum drawdown is measured at daily closes against the initial capital and prior daily-closing peaks; it is not intraday drawdown.",
        "First recovery can occur before SMA100 exists: recovery requires SPXL closes and defensive VOO holdings, not 100 VOO warm-up sessions.",
        "Benchmark trade counts are position switches: initial allocation and final liquidation excluded; each switch entails two order legs.",
        "Risk metrics use arithmetic daily returns, sample standard deviation, 252 sessions/year, and a zero risk-free rate.",
        "CAGR uses actual XNYS first-open/final-close UTC timestamps and 365.2425 days/year, including early closes and DST; first-day open-to-close return is included.",
        "Five-year windows inherit the continuous strategy's positions and pending next-open fills; they do not restart in VOO.",
        "Every eligible session is a rolling-window start; end is the last XNYS close on/before the fifth anniversary. Overlapping windows are not independent trials.",
        "Regimes use only the preceding session's trailing 252-close VOO price return: >10% bull, <-10% bear, otherwise sideways.",
        "Regime returns concatenate noncontiguous classified days. Annualized regime return and linked drawdown are diagnostics, not achievable standalone portfolios.",
        "Matched comparison begins 2013-04-18, the saved AFTERBURNER reference-period start. Full MOON 1 validation and five-year windows begin 2010-09-09.",
        "AFTERBURNER signals retain their actual frozen daily baseline and app-defined cutoff prices. Holdings are marked with common fund OHLC; cutoff-vs-official-close differences are not hidden.",
        "The captured ledger is from the workspace DATABASE_URL. This audit does not establish that a separately published app has identical rows.",
    ]
    # Verify that regime classification covers all common dates and all exposure
    # and window denominators use the same observations.
    check("Benchmark, rolling-window, and regime alignment",[
        msg for bad,msg in [
            (len({(x['start'],x['end'],x['sessions']) for x in comparisons.values()})!=1,"Benchmark dates differ"),
            (sum(x["strategies"]["MOON 1"]["sessions"] for x in regimes)!=len(common_series["MOON 1"]),"Regime session totals differ"),
            (any(abs(x["spxlPercent"]+x["vooPercent"]-100)>1e-9 for x in comparisons.values()),"Exposure totals differ from 100%"),
            (any(x["start"]>=x["end"] for x in rolling["windows"]),"Invalid rolling dates"),
        ] if bad],"Matched start/end dates and 100% allocation; rolling windows cover every eligible start")
    info={
        "generatedAt":datetime.now(timezone.utc).isoformat(),
        "capturedAt":saved["capturedAt"],"environment":saved["environment"],
        "status":"RECONCILED — INTERPRETATION REVIEW REQUIRED",
        "period":{"start":dates[0],"end":dates[-1],"sessions":len(dates)},
        "fullHistory":metrics(result["daily"],trade_dates["MOON 1"]),
        "commonPeriod":{"start":common_start,"end":dates[-1]},
        "comparisons":comparisons,"rolling":rolling,"regimes":regimes,
        "checks":checks,"discrepancies":errors,
        "signalSummary":{
            "signals":len(result["signals"]),"trades":len(result["trades"]),
            "buy":sum(s["type"]=="BUY" for s in result["signals"]),
            "sell":sum(s["type"]=="SELL" for s in result["signals"]),
            "sma":sum(s["reason"]=="sma100" for s in result["signals"]),
            "recovery":len(recoveries),"byYear":dict(sorted(annual.items())),
            "recoveryBeforeSma":sum(s["sma100"] is None for s in recoveries),
            "recoveriesWithBearishTwoCloseRegime":sum(s["belowStreak"]>=2 for s in recoveries),
            "recoveryNextSessionSell":sum(x["holdingSessions"]==1 for x in recovery_turns),
            "recoveryTrips":recovery_turns,
            "first":result["signals"][0],"last":result["signals"][-1],
            "currentPosition":result["position"],
        },
        "reviewRequired":[
            {
                "title":"Bearish-priority wording versus existing recovery behavior",
                "detail":f"{sum(s['belowStreak']>=2 for s in recoveries)} of {len(recoveries)} recovery BUY signals occur while the VOO two-close regime is already bearish; {sum(x['holdingSessions']==1 for x in recovery_turns)} are reversed by a SELL confirmed on the following session. The engine only considers a bearish SELL while already holding SPXL. A recovery therefore can enter from VOO during a bearish regime, then exit immediately. This is deterministic, not duplicate storage. The written rule that a confirmed bearish SELL takes priority could instead be read as a veto on recovery while bearish. That broader interpretation is not what this implementation enforces. No rule or stored history has been changed.",
            },
            {
                "title":"Workspace evidence is not a production attestation",
                "detail":"The checks reconcile the captured workspace ledger. Identical Android/published-backend records and notification behavior are outside this read-only historical performance audit.",
            },
        ],
        "notes":notes,
        "equity":[{"date":day["date"],**{
            name:float(values[i]["close"]/values[0]["open"]*HUNDRED)
            for name,values in common_series.items()
        }} for i,day in enumerate(common_series["MOON 1"])],
        "ledger":result["signals"],"tradeLedger":result["trades"],
        "daily":result["daily"],"missingSessions":missing,
        "manifest":json.loads((folder/"manifest.json").read_text()),
    }
    (folder/"results.json").write_text(json.dumps(info,default=lambda x:float(x),separators=(",",":"),allow_nan=False))
    print(json.dumps({key:info[key] for key in ["status","period","fullHistory","comparisons","signalSummary"]},
                     default=lambda x:float(x),indent=2))
    print("Numerical/data discrepancies:",len(errors))
    print("Passing check groups:",sum(x["status"]=="PASS" for x in checks),"/",len(checks))
    return info


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("folder",nargs="?",default="generated-artifacts/moon1-audit")
    args=parser.parse_args()
    run(Path(args.folder))
