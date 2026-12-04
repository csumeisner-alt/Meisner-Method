"""One-time historical baseline and exchange calendar; no current daily-close dependency."""
import json
import sys
from datetime import datetime, timedelta, timezone


def calendar_rows(calendar, start, end):
    rows = []
    # The strategy intentionally follows XNYS core sessions. Overnight 23/5
    # sessions do not add observations or change the next 9:30 a.m. ET target.
    for session in calendar.sessions_in_range(start, end):
        # The user's cutoff is explicitly 3pm Central (4pm Eastern), including
        # early-close trading days. On those days the regular quote is frozen.
        midnight = session.tz_localize(None).tz_localize(calendar.tz)
        cutoff = midnight + timedelta(hours=16)
        rows.append({
            "sessionDate": session.date().isoformat(),
            "timestamp": int(midnight.timestamp()),
            "cutoffAt": cutoff.astimezone(timezone.utc).isoformat(),
            "regularCloseAt": calendar.session_close(session).isoformat(),
            "nextSessionOpenAt": calendar.session_open(calendar.next_session(session)).isoformat(),
        })
    return rows


def fetch_seed(calendar_only=False, now=None):
    import exchange_calendars
    from fetch_afterburner_history import ProviderCloseLagError, validate_daily_rows
    from fetch_chart import fetch_chart_history

    now = now or datetime.now(timezone.utc)
    local_date = now.astimezone(__import__("zoneinfo").ZoneInfo("America/New_York")).date()
    end = local_date + timedelta(days=740)
    calendar = exchange_calendars.get_calendar("XNYS", end=(end + timedelta(days=20)).isoformat())
    if calendar_only:
        return calendar_rows(calendar, (local_date - timedelta(days=30)).isoformat(), end.isoformat())

    # Never seed today's daily bar: from activation forward the captured live
    # feed, not Yahoo's daily publication, defines the strategy close.
    latest = calendar.date_to_session((local_date - timedelta(days=1)).isoformat(), direction="previous")
    history = fetch_chart_history("VOO", "max", "1d")
    for _ in range(10):
        try:
            _, candles = validate_daily_rows(history, calendar, latest)
            break
        except ProviderCloseLagError:
            latest = calendar.previous_session(latest)
    else:
        raise ValueError("No complete historical baseline was available")
    if len(candles) < 101:
        raise ValueError("At least 101 historical baseline closes are required")
    return {
        "baseline": candles,
        "calendar": calendar_rows(calendar, latest.date().isoformat(), end.isoformat()),
    }


if __name__ == "__main__":
    try:
        print(json.dumps(fetch_seed("--calendar" in sys.argv), allow_nan=False, separators=(",", ":")))
    except Exception as error:
        print(json.dumps({"error": str(error)}))
