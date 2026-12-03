#!/usr/bin/env python3
"""Fetch and validate completed VOO daily closes for the V5 strategy."""

import json
import math
import sys
from datetime import datetime, timedelta, timezone

from fetch_chart import fetch_chart_history


TIME_ZONE = "America/New_York"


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
        raise ValueError(f"VOO daily history is missing completed XNYS sessions: {sample}")
    if expected_sessions[-1] != latest_date:
        raise ValueError("The XNYS calendar did not return the latest completed session")

    return expected_sessions, [rows_by_date[session] for session in expected_sessions]


def fetch_history(now=None):
    import exchange_calendars

    current_time = as_utc(now)
    calendar = exchange_calendars.get_calendar("XNYS")
    latest_session = get_latest_completed_session(calendar, current_time)
    history = fetch_chart_history("VOO", "max", "1d")
    if history.empty:
        raise ValueError("Yahoo returned no VOO daily history")

    expected_sessions, candles = validate_daily_rows(history, calendar, latest_session)
    return {
        "symbol": "VOO",
        "source": "Yahoo Finance",
        "timezone": TIME_ZONE,
        "interval": "1d",
        "fetchedAt": current_time.isoformat().replace("+00:00", "Z"),
        "latestCompletedSession": latest_session.date().isoformat(),
        "expectedSessions": expected_sessions,
        "candles": candles,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(fetch_history(), separators=(",", ":")))
    except Exception as error:
        print(json.dumps({"error": str(error)}, separators=(",", ":")))
