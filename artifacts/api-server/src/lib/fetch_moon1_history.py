#!/usr/bin/env python3
"""Fetch complete, official VOO and SPXL daily OHLC history for MOON 1."""

import json
import math
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from fetch_chart import fetch_chart_history

TIME_ZONE = "America/New_York"
SYMBOLS = ("VOO", "SPXL")
MAX_CACHE_AGE_SECONDS = 30
MAX_RESPONSE_AGE_SECONDS = 120


def fetch_freshness(symbol, calendar, latest_session, history_close, now):
    params = urlencode({"range": "10d", "interval": "1d", "events": "div,splits"})
    request = Request(
        f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?{params}",
        headers={"User-Agent": "Mozilla/5.0"},
    )
    with urlopen(request, timeout=15) as response:
        payload = json.loads(response.read().decode("utf-8"))
        response_date = response.headers.get("Date")
        cache_age = response.headers.get("Age")
        cache_control = response.headers.get("Cache-Control")
    if not response_date or not re.fullmatch(r"\d+", str(cache_age or "")):
        raise ValueError(f"{symbol} daily history is missing Yahoo freshness headers")
    source_time = parsedate_to_datetime(response_date)
    if source_time.tzinfo is None:
        source_time = source_time.replace(tzinfo=timezone.utc)
    source_time = source_time.astimezone(timezone.utc)
    cache_age = int(cache_age)
    max_age = re.search(r"(?:^|,)\s*max-age=(\d+)", cache_control or "", re.IGNORECASE)
    stale = re.search(r"(?:^|,)\s*stale-while-revalidate=(\d+)", cache_control or "", re.IGNORECASE)
    if not max_age or not stale:
        raise ValueError(f"{symbol} daily history is missing Yahoo cache limits")
    if cache_age > min(MAX_CACHE_AGE_SECONDS, int(max_age.group(1)) + int(stale.group(1))):
        raise ValueError(f"{symbol} daily history response is stale")
    response_age = (now - source_time).total_seconds() + cache_age
    if response_age < -60 or response_age > MAX_RESPONSE_AGE_SECONDS:
        raise ValueError(f"{symbol} daily history response date is stale")

    result = payload.get("chart", {}).get("result")
    chart = result[0] if isinstance(result, list) and result else None
    timestamps = chart.get("timestamp") if isinstance(chart, dict) else None
    quotes = chart.get("indicators", {}).get("quote") if isinstance(chart, dict) else None
    closes = quotes[0].get("close") if isinstance(quotes, list) and quotes else None
    if not isinstance(timestamps, list) or not isinstance(closes, list) or len(timestamps) != len(closes):
        raise ValueError(f"{symbol} fresh daily history has incomplete candles")
    latest_date = latest_session.date().isoformat()
    matches = []
    for timestamp, close in zip(timestamps, closes):
        try:
            date = datetime.fromtimestamp(int(timestamp), timezone.utc).astimezone(calendar.tz).date().isoformat()
            numeric = float(close)
        except (TypeError, ValueError, OverflowError):
            continue
        if date == latest_date and math.isfinite(numeric) and numeric > 0:
            matches.append(numeric)
    if len(matches) != 1 or not math.isclose(matches[0], history_close, rel_tol=0, abs_tol=0.000001):
        raise ValueError(f"{symbol} latest daily close does not match Yahoo's fresh chart response")
    return {
        "sourceResponseAt": source_time.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "sourceCacheAgeSeconds": cache_age,
        "sourceMaxAgeSeconds": int(max_age.group(1)),
        "sourceStaleWhileRevalidateSeconds": int(stale.group(1)),
    }


def session_date(timestamp, calendar):
    if timestamp.tzinfo is None:
        raise ValueError("Daily candle timestamp has no timezone")
    local = timestamp.tz_convert(calendar.tz)
    if local.hour or local.minute or local.second:
        raise ValueError("Daily candle timestamp is not at the local session boundary")
    return local.date().isoformat()


def read_symbol(symbol, calendar, latest_session):
    history = fetch_chart_history(symbol, "max", "1d")
    if history.empty:
        raise ValueError(f"Yahoo returned no {symbol} daily history")
    latest_date = latest_session.date().isoformat()
    rows = {}
    splits = {}
    for timestamp, row in history.iterrows():
        date = session_date(timestamp, calendar)
        if date > latest_date:
            continue
        if not calendar.is_session(date):
            raise ValueError(f"Yahoo returned a {symbol} candle outside an XNYS session: {date}")
        split = row.get("Stock Splits")
        try:
            split_value = float(split)
        except (TypeError, ValueError):
            split_value = 0
        if math.isfinite(split_value) and split_value > 0 and split_value != 1:
            splits[date] = split_value
        values = {}
        for field in ("Open", "High", "Low", "Close"):
            try:
                numeric = float(row.get(field))
            except (TypeError, ValueError):
                numeric = math.nan
            values[field.lower()] = numeric
        if not all(math.isfinite(value) and value > 0 for value in values.values()):
            if date == latest_date:
                raise ValueError(f"{symbol} latest completed daily candle is incomplete")
            continue
        if date in rows:
            raise ValueError(f"Yahoo returned duplicate {symbol} candles for {date}")
        rows[date] = {"timestamp": int(timestamp.timestamp()), **values}

    if latest_date not in rows:
        raise ValueError(f"{symbol} completed daily close is unavailable for {latest_date}")
    return rows, splits


def apply_split_adjustment(rows, splits):
    """Express all historical OHLC prices in the latest share denomination."""
    dates = sorted(rows)
    future_split_factor = 1.0
    adjusted = {}
    for date in reversed(dates):
        row = rows[date]
        adjusted[date] = {
            "timestamp": row["timestamp"],
            **{field: row[field] / future_split_factor for field in ("open", "high", "low", "close")},
        }
        split = splits.get(date)
        if split:
            future_split_factor *= split
    return adjusted


def fetch_history(now=None):
    import exchange_calendars

    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValueError("As-of time must include a timezone")
    now = now.astimezone(timezone.utc)
    calendar = exchange_calendars.get_calendar("XNYS")
    local_date = now.astimezone(calendar.tz).date()
    sessions = calendar.sessions_in_range(
        (local_date - timedelta(days=14)).isoformat(),
        local_date.isoformat(),
    )
    completed = [
        session for session in sessions
        if calendar.session_close(session).to_pydatetime().astimezone(timezone.utc) <= now
    ]
    if not completed:
        raise ValueError("No completed XNYS session is available yet")
    latest_session = completed[-1]
    latest_date = latest_session.date().isoformat()

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = {
            symbol: executor.submit(read_symbol, symbol, calendar, latest_session)
            for symbol in SYMBOLS
        }
        raw = {symbol: futures[symbol].result() for symbol in SYMBOLS}

    common_start = max(min(raw[symbol][0]) for symbol in SYMBOLS)
    expected_sessions = [
        session.date().isoformat()
        for session in calendar.sessions_in_range(common_start, latest_date)
    ]
    if not expected_sessions or expected_sessions[-1] != latest_date:
        raise ValueError("The XNYS calendar did not return the latest completed session")

    adjusted = {
        symbol: apply_split_adjustment(*raw[symbol])
        for symbol in SYMBOLS
    }
    for symbol in SYMBOLS:
        missing = [date for date in expected_sessions if date not in raw[symbol][0]]
        if missing:
            raise ValueError(f"{symbol} history has missing XNYS sessions: {', '.join(missing[:3])}")

    cross_checks = {}
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = {
            symbol: executor.submit(
                fetch_freshness,
                symbol,
                calendar,
                latest_session,
                raw[symbol][0][latest_date]["close"],
                datetime.now(timezone.utc),
            )
            for symbol in SYMBOLS
        }
        cross_checks = {symbol: futures[symbol].result() for symbol in SYMBOLS}

    candles = {}
    for symbol in SYMBOLS:
        candles[symbol] = []
        for date in expected_sessions:
            row = adjusted[symbol][date]
            session = calendar.date_to_session(date, direction="none")
            next_session = calendar.next_session(session)
            next_open = calendar.session_open(next_session).to_pydatetime()
            if next_open.tzinfo is None:
                next_open = next_open.replace(tzinfo=timezone.utc)
            candles[symbol].append({
                "sessionDate": date,
                "timestamp": row["timestamp"],
                "open": row["open"],
                "high": row["high"],
                "low": row["low"],
                "close": row["close"],
                "nextSessionOpenAt": next_open.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
            })

    freshness = max(cross_checks.values(), key=lambda item: item["sourceResponseAt"])
    return {
        **freshness,
        "latestCompletedSession": latest_date,
        "expectedSessions": expected_sessions,
        "vooCandles": candles["VOO"],
        "spxlCandles": candles["SPXL"],
        "priceBasis": "Yahoo split-adjusted OHLC; dividends excluded from modeled performance",
    }


if __name__ == "__main__":
    try:
        print(json.dumps(fetch_history(), separators=(",", ":")))
    except Exception as error:
        print(json.dumps({"error": str(error)}))
        sys.exit(1)
