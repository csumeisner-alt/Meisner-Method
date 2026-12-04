#!/usr/bin/env python3
"""Fetch and validate completed VOO daily closes for the V5 strategy."""

import json
import math
import re
import sys
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from fetch_chart import fetch_chart_history


TIME_ZONE = "America/New_York"
YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/VOO"
MAX_YAHOO_CACHE_AGE_SECONDS = 30
MAX_YAHOO_RESPONSE_AGE_SECONDS = 120


class ProviderCloseLagError(ValueError):
    """Only the newest completed session lacks Yahoo's official daily close."""


def epoch_seconds(value):
    if value.tzinfo is None:
        raise ValueError("VOO daily candle timestamp has no timezone")
    result = int(value.timestamp())
    if result <= 0:
        raise ValueError("VOO daily candle timestamp is invalid")
    return result


def as_utc(value):
    if value is None:
        return datetime.now(timezone.utc)
    if value.tzinfo is None:
        raise ValueError("As-of time must be timezone-aware")
    return value.astimezone(timezone.utc)


def get_latest_completed_session(calendar, now):
    local_date = now.astimezone(calendar.tz).date()
    start_date = local_date - timedelta(days=14)
    sessions = calendar.sessions_in_range(start_date.isoformat(), local_date.isoformat())
    completed = [
        session
        for session in sessions
        if calendar.session_close(session).to_pydatetime().astimezone(timezone.utc) <= now
    ]
    if not completed:
        raise ValueError("No completed XNYS session is available yet")
    return completed[-1]


def validate_daily_rows(history, calendar, latest_completed_session):
    latest_date = latest_completed_session.date().isoformat()
    rows_by_date = {}

    for timestamp, row in history.iterrows():
        if timestamp.tzinfo is None:
            raise ValueError("VOO daily candle timestamp has no timezone")
        local_timestamp = timestamp.tz_convert(calendar.tz)
        session_date = local_timestamp.date().isoformat()
        if (
            local_timestamp.hour != 0
            or local_timestamp.minute != 0
            or local_timestamp.second != 0
        ):
            raise ValueError(f"VOO candle timestamp is not a daily boundary: {session_date}")
        if session_date > latest_date:
            # The current session may have an unfinished daily candle. It is
            # intentionally ignored until the official XNYS close has passed.
            continue
        if not calendar.is_session(session_date):
            raise ValueError(f"Yahoo returned a VOO candle outside an XNYS session: {session_date}")
        close = row.get("Close")
        try:
            close = float(close)
        except (TypeError, ValueError):
            close = None
        if close is None or not math.isfinite(close) or close <= 0:
            if session_date == latest_date:
                raise ProviderCloseLagError(f"The completed VOO close is invalid for {session_date}")
            raise ValueError(f"The completed VOO close is invalid for {session_date}")
        if session_date in rows_by_date:
            raise ValueError(f"Yahoo returned duplicate VOO daily candles for {session_date}")
        session_label = calendar.date_to_session(session_date, direction="none")
        next_session = calendar.next_session(session_label)
        next_open = calendar.session_open(next_session).to_pydatetime()
        if next_open.tzinfo is None:
            next_open = next_open.replace(tzinfo=timezone.utc)
        rows_by_date[session_date] = {
            "sessionDate": session_date,
            "timestamp": epoch_seconds(timestamp),
            "close": close,
            "nextSessionOpenAt": next_open.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
        }

    if not rows_by_date:
        raise ValueError("Yahoo returned no completed VOO daily candles")

    first_date = min(rows_by_date)
    expected_sessions = [
        session.date().isoformat()
        for session in calendar.sessions_in_range(first_date, latest_date)
    ]
    missing = [session for session in expected_sessions if session not in rows_by_date]
    if missing:
        sample = ", ".join(missing[:3])
        if missing == [latest_date]:
            raise ProviderCloseLagError(f"VOO daily history is missing completed XNYS sessions: {sample}")
        raise ValueError(f"VOO daily history is missing completed XNYS sessions: {sample}")
    if expected_sessions[-1] != latest_date:
        raise ValueError("The XNYS calendar did not return the latest completed session")

    return expected_sessions, [rows_by_date[session] for session in expected_sessions]


def validate_daily_rows_allowing_close_lag(history, calendar, latest_completed_session, now):
    """Validate history, tolerating only a not-yet-published newest official close.

    Yahoo can list a completed session's daily candle without its close for a
    while after the bell. That session is then excluded (never estimated) and
    history is validated through the previous completed session. The allowance
    ends at the next session's open; after that the gap fails closed.
    """
    try:
        expected, candles = validate_daily_rows(history, calendar, latest_completed_session)
        return latest_completed_session, expected, candles, None
    except ProviderCloseLagError:
        next_open = calendar.session_open(
            calendar.next_session(latest_completed_session),
        ).to_pydatetime().astimezone(timezone.utc)
        if now >= next_open:
            raise
    previous_session = calendar.previous_session(latest_completed_session)
    expected, candles = validate_daily_rows(history, calendar, previous_session)
    return previous_session, expected, candles, latest_completed_session.date().isoformat()


def validate_yahoo_freshness(
    response_date,
    cache_age,
    cache_control,
    payload,
    calendar,
    latest_completed_session,
    history_close,
    now,
):
    if not response_date or not re.fullmatch(r"\d+", str(cache_age or "")):
        raise ValueError("Yahoo daily-chart response is missing its Date or Age header")
    try:
        source_time = parsedate_to_datetime(response_date)
    except (TypeError, ValueError):
        raise ValueError("Yahoo daily-chart Date header is invalid") from None
    if source_time.tzinfo is None:
        source_time = source_time.replace(tzinfo=timezone.utc)
    source_time = source_time.astimezone(timezone.utc)
    cache_age = int(cache_age)
    max_age_match = re.search(r"(?:^|,)\s*max-age=(\d+)", cache_control or "", re.IGNORECASE)
    stale_match = re.search(
        r"(?:^|,)\s*stale-while-revalidate=(\d+)",
        cache_control or "",
        re.IGNORECASE,
    )
    if not max_age_match or not stale_match:
        raise ValueError("Yahoo daily-chart response is missing cache-freshness limits")
    max_stale = int(max_age_match.group(1)) + int(stale_match.group(1))
    if cache_age > min(MAX_YAHOO_CACHE_AGE_SECONDS, max_stale):
        raise ValueError(f"Yahoo daily-chart response is stale ({cache_age}s cache age)")
    response_age = (now - source_time).total_seconds() + cache_age
    if response_age < -60 or response_age > MAX_YAHOO_RESPONSE_AGE_SECONDS:
        raise ValueError("Yahoo daily-chart response Date is stale or in the future")

    result = (payload or {}).get("chart", {}).get("result")
    if not isinstance(result, list) or not result or not isinstance(result[0], dict):
        raise ValueError("Yahoo daily-chart freshness response contains no chart result")
    chart = result[0]
    timestamps = chart.get("timestamp")
    quotes = (chart.get("indicators") or {}).get("quote")
    closes = quotes[0].get("close") if isinstance(quotes, list) and quotes else None
    if not isinstance(timestamps, list) or not isinstance(closes, list) or len(timestamps) != len(closes):
        raise ValueError("Yahoo daily-chart freshness response has incomplete candles")

    latest_date = latest_completed_session.date().isoformat()
    verified_rows = {}
    for timestamp, close in zip(timestamps, closes):
        try:
            timestamp = int(timestamp)
            session_date = datetime.fromtimestamp(timestamp, timezone.utc).astimezone(calendar.tz).date().isoformat()
            numeric_close = float(close)
        except (TypeError, ValueError, OverflowError):
            continue
        if session_date > latest_date:
            continue
        if not calendar.is_session(session_date):
            continue
        if not math.isfinite(numeric_close) or numeric_close <= 0:
            continue
        if session_date in verified_rows:
            raise ValueError(f"Yahoo daily-chart freshness response has duplicate {session_date} candles")
        verified_rows[session_date] = numeric_close

    if latest_date not in verified_rows:
        raise ValueError("Yahoo daily-chart freshness response is missing the latest completed XNYS close")
    cross_check_close = verified_rows[latest_date]
    if not math.isclose(cross_check_close, float(history_close), rel_tol=0, abs_tol=0.000001):
        raise ValueError("Yahoo daily and max-history closes disagree for the latest completed XNYS session")

    return {
        "sourceResponseAt": source_time.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "sourceCacheAgeSeconds": cache_age,
        "sourceMaxAgeSeconds": int(max_age_match.group(1)),
        "sourceStaleWhileRevalidateSeconds": int(stale_match.group(1)),
        "crossCheckSession": latest_date,
        "crossCheckClose": cross_check_close,
    }


def fetch_yahoo_freshness(calendar, latest_completed_session, history_close, now):
    params = urlencode({"range": "10d", "interval": "1d", "events": "div,splits"})
    request = Request(
        f"{YAHOO_CHART_URL}?{params}",
        headers={"User-Agent": "Mozilla/5.0"},
    )
    try:
        with urlopen(request, timeout=15) as response:
            payload = json.loads(response.read().decode("utf-8"))
            return validate_yahoo_freshness(
                response.headers.get("Date"),
                response.headers.get("Age"),
                response.headers.get("Cache-Control"),
                payload,
                calendar,
                latest_completed_session,
                history_close,
                now,
            )
    except Exception as error:
        if isinstance(error, ValueError):
            raise
        raise ValueError(f"Yahoo daily-chart freshness check failed: {error}") from error


def fetch_history(now=None):
    import exchange_calendars

    current_time = as_utc(now)
    calendar = exchange_calendars.get_calendar("XNYS")
    latest_session = get_latest_completed_session(calendar, current_time)
    history = fetch_chart_history("VOO", "max", "1d")
    if history.empty:
        raise ValueError("Yahoo returned no VOO daily history")

    latest_session, expected_sessions, candles, awaiting_session = (
        validate_daily_rows_allowing_close_lag(history, calendar, latest_session, current_time)
    )
    freshness = fetch_yahoo_freshness(
        calendar,
        latest_session,
        candles[-1]["close"],
        datetime.now(timezone.utc),
    )
    result = {
        "symbol": "VOO",
        "source": "Yahoo Finance",
        "timezone": TIME_ZONE,
        "interval": "1d",
        "fetchedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "latestCompletedSession": latest_session.date().isoformat(),
        "expectedSessions": expected_sessions,
        "candles": candles,
        **freshness,
    }
    if awaiting_session:
        result["awaitingOfficialCloseSession"] = awaiting_session
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(fetch_history(), separators=(",", ":")))
    except Exception as error:
        print(json.dumps({"error": str(error)}, separators=(",", ":")))
