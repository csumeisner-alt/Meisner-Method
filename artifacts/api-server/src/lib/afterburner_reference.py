#!/usr/bin/env python3
"""Independent Decimal-based V5 replay used for validation and audit output."""

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import json
import sys

SMA_PERIOD = 100
REFERENCE_START = "2013-04-18"
REFERENCE_END = "2026-12-01"


def _decimal(value, field, session_date):
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError(f"{field} is invalid for {session_date}") from None
    if not result.is_finite() or result <= 0:
        raise ValueError(f"{field} is invalid for {session_date}")
    return result


def _calendar():
    import exchange_calendars

    return exchange_calendars.get_calendar("XNYS")


def _next_xnys_open(calendar, session_date):
    session = calendar.date_to_session(session_date, direction="none")
    next_session = calendar.next_session(session)
    opened = calendar.session_open(next_session).to_pydatetime()
    if opened.tzinfo is None:
        opened = opened.replace(tzinfo=timezone.utc)
    return opened.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _normalize_utc(value):
    if not isinstance(value, str):
        raise ValueError("Next-session open timestamp is invalid")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("Next-session open timestamp is invalid") from None
    if parsed.tzinfo is None:
        raise ValueError("Next-session open timestamp is missing a timezone")
    return parsed.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def replay(candles, verify_execution_calendar=True):
    if not isinstance(candles, list) or len(candles) < SMA_PERIOD + 1:
        return {"baseline": None, "signals": [], "finalPosition": None}

    dates = []
    closes = []
    next_opens = []
    for candle in candles:
        if not isinstance(candle, dict):
            raise ValueError("A candle is not an object")
        session_date = candle.get("sessionDate")
        if not isinstance(session_date, str) or len(session_date) != 10:
            raise ValueError("A candle has an invalid session date")
        if dates and session_date <= dates[-1]:
            raise ValueError(f"Duplicate or unordered session: {session_date}")
        dates.append(session_date)
        closes.append(_decimal(candle.get("close"), "close", session_date))
        next_opens.append(candle.get("nextSessionOpenAt"))

    calendar = _calendar()
    expected = [
        session.date().isoformat()
        for session in calendar.sessions_in_range(dates[0], dates[-1])
    ]
    if expected != dates:
        raise ValueError("History does not contain a complete consecutive XNYS session sequence")

    smas = [None] * len(closes)
    for index in range(SMA_PERIOD - 1, len(closes)):
        window = closes[index - SMA_PERIOD + 1:index + 1]
        smas[index] = sum(window, Decimal(0)) / Decimal(SMA_PERIOD)

    position = None
    pending_direction = None
    pending_date = None
    pending_close = None
    pending_sma = None
    baseline = None
    signals = []

    for index in range(SMA_PERIOD - 1, len(closes)):
        close = closes[index]
        sma = smas[index]
        session_date = dates[index]
        direction = "above" if close > sma else "below" if close < sma else None

        if direction is None:
            pending_direction = None
            pending_date = None
            pending_close = None
            pending_sma = None
            continue

        target = "SPXL" if direction == "above" else "VOO"
        if position == target:
            pending_direction = None
            pending_date = None
            pending_close = None
            pending_sma = None
            continue

        if pending_direction == direction and pending_date == dates[index - 1]:
            if position is None:
                position = target
                baseline = {
                    "position": position,
                    "firstQualifyingSession": pending_date,
                    "confirmationSession": session_date,
                    "firstQualifyingClose": str(pending_close),
                    "firstQualifyingSma100": str(pending_sma),
                    "confirmationClose": str(close),
                    "confirmationSma100": str(sma),
                }
            else:
                execution_at = _next_xnys_open(calendar, session_date)
                supplied_open = _normalize_utc(next_opens[index])
                if verify_execution_calendar and supplied_open != execution_at:
                    raise ValueError(
                        f"Wrong next XNYS open for {session_date}: "
                        f"received {supplied_open}, expected {execution_at}"
                    )
                signals.append({
                    "type": "BUY" if direction == "above" else "SELL",
                    "firstQualifyingSession": pending_date,
                    "confirmationSession": session_date,
                    "firstQualifyingClose": str(pending_close),
                    "firstQualifyingSma100": str(pending_sma),
                    "closePrice": str(close),
                    "sma100": str(sma),
                    "priorPosition": position,
                    "targetPosition": target,
                    "executionAt": execution_at,
                })
                position = target
            pending_direction = None
            pending_date = None
            pending_close = None
            pending_sma = None
        else:
            pending_direction = direction
            pending_date = session_date
            pending_close = close
            pending_sma = sma

    return {
        "baseline": baseline,
        "signals": signals,
        "finalPosition": position,
    }


def audit_rows(reference):
    return [
        signal
        for signal in reference["signals"]
        if REFERENCE_START <= signal["confirmationSession"] <= REFERENCE_END
    ]


if __name__ == "__main__":
    try:
        payload = json.load(sys.stdin)
        result = replay(payload["candles"])
        print(json.dumps(result, separators=(",", ":")))
    except Exception as error:
        print(json.dumps({"error": str(error)}, separators=(",", ":")))
        sys.exit(1)
