"""Independent share-based MOON 1 audit and matched-period statistics.

This does not import production strategy code or write any database data.
Decimal arithmetic is used for thresholds, SMA, shares, and portfolio values.
"""
from bisect import bisect_left, bisect_right
from collections import Counter
from datetime import date, datetime
from decimal import Decimal, getcontext
from math import sqrt
from statistics import mean, median, stdev

getcontext().prec = 36
D = lambda value: Decimal(str(value))
ZERO, ONE, HUNDRED = D(0), D(1), D(100)


def rolling_sma(closes, period=100):
    return [
        sum(closes[i - period + 1:i + 1], ZERO) / D(period)
        if i >= period - 1 else None
        for i in range(len(closes))
    ]


def replay(snapshot):
    """Independent oracle: own units of one fund; swap units at next open."""
    days = snapshot["expectedSessions"]
    bars = {"VOO": snapshot["vooCandles"], "SPXL": snapshot["spxlCandles"]}
    close = {k: [D(b["close"]) for b in rows] for k, rows in bars.items()}
    sma = rolling_sma(close["VOO"])
    position, shares = "VOO", HUNDRED / D(bars["VOO"][0]["open"])
    pending, decline, deadline = None, None, None
    recovery_used, episode = False, 0
    above, below = 0, 0
    signals, trades, daily = [], [], []
    peak, max_dd = HUNDRED, ZERO
    for i, day in enumerate(days):
        open_equity = shares * D(bars[position][i]["open"])
        if pending is not None:
            assert pending["executionSession"] == day
            position = pending["newPosition"]
            shares = open_equity / D(bars[position][i]["open"])
            trades.append({
                "confirmationSession": pending["confirmationSession"],
                "executionSession": day,
                "executionPrice": D(bars[position][i]["open"]),
                "executionAt": pending["executionAt"],
                "modelValueAfterExecution": open_equity,
                "previousPosition": pending["previousPosition"],
                "newPosition": position,
            })
            pending = None
            decline, deadline = None, None
            if position == "VOO":
                recovery_used = False
                episode += 1
        value = shares * close[position][i]
        peak = max(peak, value)
        max_dd = min(max_dd, (value / peak - ONE) * HUNDRED)
        average = sma[i]
        if average is not None and close["VOO"][i] > average:
            above, below = above + 1, 0
        elif average is not None and close["VOO"][i] < average:
            above, below = 0, below + 1
        else:
            above, below = 0, 0
        reason = direction = None
        if position == "VOO" and above >= 2:
            reason, direction = "sma100", "BUY"
        elif position == "SPXL" and below >= 2:
            reason, direction = "sma100", "SELL"
        recovery_index = None
        if position == "VOO" and not recovery_used:
            if deadline is not None and i > deadline:
                decline, deadline = None, None
            if (reason is None and decline is not None and decline < i <= deadline
                    and i >= 2
                    and close["SPXL"][i] > max(close["SPXL"][i-2:i]) * D("1.01")):
                reason, direction = "recovery_override", "BUY"
                recovery_index = decline
                recovery_used = True
                decline, deadline = None, None
            if (reason is None and decline is None and i >= 5
                    and close["SPXL"][i] <= close["SPXL"][i-5] * D("0.92")):
                decline, deadline = i, i + 5
        elif position == "SPXL":
            decline, deadline = None, None
        if reason:
            target = "SPXL" if direction == "BUY" else "VOO"
            next_bar = bars[target][i+1] if i+1 < len(days) else None
            pending = {
                "type": direction, "reason": reason, "index": i, "episode": episode,
                "confirmationSession": day,
                "firstQualifyingSession": days[i-1] if reason == "sma100" else None,
                "confirmationVooClose": close["VOO"][i],
                "sma100": average, "confirmationSpxlClose": close["SPXL"][i],
                "recoveryDeclineSession": days[recovery_index] if recovery_index is not None else None,
                "previousPosition": position, "newPosition": target,
                "executionSession": days[i+1] if next_bar else bars["VOO"][i]["nextSessionOpenAt"][:10],
                "executionAt": bars["VOO"][i]["nextSessionOpenAt"],
                "executionPrice": D(next_bar["open"]) if next_bar else None,
                "belowStreak": below,
            }
            signals.append(pending.copy())
        daily.append({
            "date": day, "open": open_equity, "close": value,
            "position": position, "sma100": average,
            "shares": shares, "episode": episode,
        })
    return {
        "signals": signals, "trades": trades, "daily": daily, "pending": pending,
        "position": position, "value": daily[-1]["close"],
        "totalReturn": (daily[-1]["close"]/HUNDRED-ONE)*HUNDRED,
        "maxDrawdown": max_dd,
    }


def holding_series(snapshot, ticker):
    bars = snapshot[f"{ticker.lower()}Candles"]
    shares = HUNDRED / D(bars[0]["open"])
    return [{
        "date": bar["sessionDate"], "open": shares * D(bar["open"]),
        "close": shares * D(bar["close"]), "position": ticker,
    } for bar in bars]


def modeled_signal_series(snapshot, signals, start_date, initial_position):
    """Use immutable saved signals for AFTERBURNER; no invented earlier ledger."""
    days = snapshot["expectedSessions"]
    start = days.index(start_date)
    bars = {"VOO": snapshot["vooCandles"], "SPXL": snapshot["spxlCandles"]}
    fills = {}
    for signal in signals:
        day = signal["execution_session"]
        if day >= start_date and day <= days[-1]:
            if day in fills:
                raise ValueError(f"Duplicate AFTERBURNER execution: {day}")
            fills[day] = signal["new_position"]
    position = initial_position
    shares = HUNDRED / D(bars[position][start]["open"])
    daily = []
    for i in range(start, len(days)):
        open_equity = shares * D(bars[position][i]["open"])
        if days[i] in fills:
            position = fills[days[i]]
            shares = open_equity / D(bars[position][i]["open"])
        daily.append({
            "date": days[i], "open": open_equity,
            "close": shares * D(bars[position][i]["close"]), "position": position,
        })
    return daily


def metrics(daily, trade_dates=()):
    assert daily
    base = daily[0]["open"]
    values = [float(day["close"] / base * HUNDRED) for day in daily]
    returns = []
    previous = HUNDRED
    peak = HUNDRED
    dd = 0.
    for value in values:
        returns.append(float(D(value) / previous - ONE))
        previous = D(value)
        peak = max(peak, D(value))
        dd = min(dd, float((D(value)/peak-ONE)*HUNDRED))
    years = elapsed_years(daily[0], daily[-1])
    ratio = values[-1] / 100
    volatility = stdev(returns) if len(returns) > 1 else 0
    counts = Counter(day["position"] for day in daily)
    return {
        "start": daily[0]["date"], "end": daily[-1]["date"], "sessions": len(daily),
        "startingCapital": 100, "endingCapital": values[-1],
        "cagr": (ratio ** (1 / years) - 1) * 100 if years else None,
        "totalReturn": (ratio - 1)*100, "maxDrawdown": dd,
        "sharpe": mean(returns)/volatility*sqrt(252) if volatility else None,
        "trades": sum(daily[0]["date"] <= t <= daily[-1]["date"] for t in trade_dates),
        "spxlPercent": counts["SPXL"] / len(daily) * 100,
        "vooPercent": counts["VOO"] / len(daily) * 100,
    }


def elapsed_years(first, last):
    """Use captured exchange opens/closes, including DST and early closes."""
    if first.get("openAt") and last.get("closeAt"):
        begin=datetime.fromisoformat(first["openAt"].replace("Z","+00:00"))
        end=datetime.fromisoformat(last["closeAt"].replace("Z","+00:00"))
        return (end-begin).total_seconds()/(365.2425*86400)
    # Synthetic unit fixtures have no exchange-calendar timestamps.
    return ((date.fromisoformat(last["date"])-date.fromisoformat(first["date"])).days+6.5/24)/365.2425


def five_year_windows(series):
    """Continuous strategy, every eligible session open to anniversary close."""
    moon = series["MOON 1"]
    days = [x["date"] for x in moon]
    dates = [date.fromisoformat(d) for d in days]
    output = []
    for i, start in enumerate(dates):
        try:
            anniversary = start.replace(year=start.year+5)
        except ValueError:
            anniversary = start.replace(year=start.year+5, day=28)
        if anniversary > dates[-1]:
            break
        j = bisect_right(dates, anniversary)-1
        row = {"start": days[i], "end": days[j]}
        years = elapsed_years(moon[i], moon[j])
        for name, daily in series.items():
            ratio = float(daily[j]["close"] / daily[i]["open"])
            row[name] = {"totalReturn": (ratio-1)*100, "cagr": (ratio**(1/years)-1)*100}
        output.append(row)
    if not output:
        raise ValueError("No complete five-year windows")
    cagr = [x["MOON 1"]["cagr"] for x in output]
    best = max(output, key=lambda x:x["MOON 1"]["totalReturn"])
    worst = min(output, key=lambda x:x["MOON 1"]["totalReturn"])
    return {
        "count": len(output), "best": best, "worst": worst,
        "averageCagr": mean(cagr), "medianCagr": median(cagr),
        "beatsSpxlPercent": mean(x["MOON 1"]["totalReturn"] > x["SPXL buy-and-hold"]["totalReturn"] for x in output)*100,
        "beatsVooPercent": mean(x["MOON 1"]["totalReturn"] > x["VOO buy-and-hold"]["totalReturn"] for x in output)*100,
        "windows": output,
    }


def regime_analysis(snapshot, series, start_date):
    """No-lookahead labels: previous session's trailing 252-close VOO return."""
    dates = snapshot["expectedSessions"]
    close = [D(b["close"]) for b in snapshot["vooCandles"]]
    regime = {}
    for i in range(253, len(dates)):
        trailing = close[i-1]/close[i-253]-ONE
        regime[dates[i]] = "Bull" if trailing > D(".10") else "Bear" if trailing < D("-.10") else "Sideways"
    output = []
    for label in ["Bull", "Bear", "Sideways"]:
        row = {"regime": label, "strategies": {}}
        for name, daily in series.items():
            returns = []
            prior = None
            for day in daily:
                if day["date"] >= start_date and regime.get(day["date"]) == label:
                    returns.append(float(day["close"]/(prior if prior is not None else day["open"])-ONE))
                prior = day["close"]
            wealth, peak, dd = 100., 100., 0.
            for ret in returns:
                wealth *= 1+ret
                peak = max(peak,wealth)
                dd = min(dd,(wealth/peak-1)*100)
            sigma = stdev(returns) if len(returns)>1 else 0
            row["strategies"][name] = {
                "sessions": len(returns), "linkedReturn": wealth-100,
                "annualizedReturn": ((wealth/100)**(252/len(returns))-1)*100 if returns else None,
                "linkedMaxDrawdown": dd,
                "sharpe": mean(returns)/sigma*sqrt(252) if sigma else None,
            }
        output.append(row)
    return output


def almost_equal(a,b):
    if a is None or b is None:
        return a is None and b is None
    try:
        return abs(D(a)-D(b)) <= D("1e-9") * max(ONE, abs(D(a)), abs(D(b)))
    except Exception:
        return a == b


def compare_saved(result, saved):
    errors = []
    fields = {
        "type":"signal_type", "reason":"reason", "previousPosition":"previous_position",
        "newPosition":"new_position", "confirmationSession":"confirmation_session",
        "firstQualifyingSession":"first_qualifying_session",
        "confirmationVooClose":"confirmation_voo_close", "sma100":"sma100",
        "confirmationSpxlClose":"confirmation_spxl_close",
        "recoveryDeclineSession":"recovery_decline_session",
        "executionSession":"execution_session", "executionAt":"execution_at",
        "executionPrice":"execution_price",
    }
    for category in ["signals", "trades"]:
        expected, actual = result[category], saved[category]
        if len(expected)!=len(actual):
            errors.append(f"{category} count: expected {len(expected)}, saved {len(actual)}")
        for i,(a,b) in enumerate(zip(expected, actual)):
            mapping = fields if category=="signals" else {
                "confirmationSession":"confirmation_session","executionSession":"execution_session",
                "executionAt":"execution_at","executionPrice":"execution_price",
                "modelValueAfterExecution":"model_value_after_execution",
            }
            for key, dbkey in mapping.items():
                av, bv = a.get(key), b.get(dbkey)
                # Date serialization differs only by optional millisecond suffix.
                if key=="executionAt":
                    av,bv=str(av).replace(".000Z","Z"),str(bv).replace(".000Z","Z")
                if not almost_equal(av,bv):
                    errors.append(f"{category}[{i}].{key}: expected {av}, saved {bv}")
    state=saved["state"]
    for key, dbkey in [("value","model_value"),("totalReturn","total_return_percent"),("maxDrawdown","maximum_drawdown_percent"),("position","current_position")]:
        if not almost_equal(result[key],state[dbkey]):
            errors.append(f"state.{dbkey}: expected {result[key]}, saved {state[dbkey]}")
    return errors
