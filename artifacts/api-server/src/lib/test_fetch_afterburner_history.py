import unittest
from datetime import datetime
from zoneinfo import ZoneInfo

import exchange_calendars
import pandas as pd

from fetch_afterburner_history import (
    get_latest_completed_session,
    validate_yahoo_freshness,
    validate_daily_rows,
    validate_daily_rows_allowing_close_lag,
)


EASTERN = ZoneInfo("America/New_York")
CALENDAR = exchange_calendars.get_calendar("XNYS")


def make_history(session_dates, closes=None):
    closes = closes or [100.0] * len(session_dates)
    index = [
        pd.Timestamp(f"{date} 00:00:00", tz=EASTERN)
        for date in session_dates
    ]
    return pd.DataFrame({"Close": closes}, index=index)


class AfterburnerHistoryTests(unittest.TestCase):
    def _freshness_payload(self, latest_session="2026-12-02", latest_close=679.1699829101562):
        latest = CALENDAR.date_to_session(latest_session, direction="none")
        partial = CALENDAR.date_to_session("2026-12-03", direction="none")
        return {
            "chart": {
                "result": [{
                    "timestamp": [
                        int(CALENDAR.session_open(latest).timestamp()),
                        int(CALENDAR.session_open(partial).timestamp()),
                    ],
                    "indicators": {
                        "quote": [{"close": [latest_close, 700.0]}],
                    },
                }],
            },
        }

    def test_fresh_daily_chart_cross_check_ignores_unfinished_today_candle(self):
        now = datetime.fromisoformat("2026-12-03T16:05:00+00:00")
        latest = CALENDAR.date_to_session("2026-12-02", direction="none")
        result = validate_yahoo_freshness(
            "Thu, 03 Dec 2026 16:04:00 GMT",
            "1",
            "public, max-age=10, stale-while-revalidate=20",
            self._freshness_payload(),
            CALENDAR,
            latest,
            679.1699829101562,
            now,
        )
        self.assertEqual(result["crossCheckSession"], "2026-12-02")
        self.assertEqual(result["crossCheckClose"], 679.1699829101562)
        self.assertEqual(result["sourceCacheAgeSeconds"], 1)

    def test_stale_cache_headers_fail_closed(self):
        now = datetime.fromisoformat("2026-12-03T16:05:00+00:00")
        latest = CALENDAR.date_to_session("2026-12-02", direction="none")
        with self.assertRaisesRegex(ValueError, "cache age"):
            validate_yahoo_freshness(
                "Thu, 03 Dec 2026 16:04:00 GMT",
                "31",
                "public, max-age=10, stale-while-revalidate=20",
                self._freshness_payload(),
                CALENDAR,
                latest,
                679.1699829101562,
                now,
            )

    def test_missing_or_mismatched_latest_daily_cross_check_fails_closed(self):
        now = datetime.fromisoformat("2026-12-03T16:05:00+00:00")
        latest = CALENDAR.date_to_session("2026-12-02", direction="none")
        with self.assertRaisesRegex(ValueError, "missing the latest"):
            validate_yahoo_freshness(
                "Thu, 03 Dec 2026 16:04:00 GMT",
                "1",
                "public, max-age=10, stale-while-revalidate=20",
                self._freshness_payload(latest_session="2026-12-01"),
                CALENDAR,
                latest,
                679.1699829101562,
                now,
            )
        with self.assertRaisesRegex(ValueError, "closes disagree"):
            validate_yahoo_freshness(
                "Thu, 03 Dec 2026 16:04:00 GMT",
                "1",
                "public, max-age=10, stale-while-revalidate=20",
                self._freshness_payload(latest_close=679.0),
                CALENDAR,
                latest,
                679.1699829101562,
                now,
            )

    def test_ignores_incomplete_current_session_and_uses_calendar_sessions(self):
        history = make_history([
            "2026-11-25",
            "2026-11-27",
            "2026-11-30",
            "2026-12-01",
            "2026-12-02",
            "2026-12-03",
        ])
        now = datetime.fromisoformat("2026-12-03T15:59:00-05:00")
        latest = get_latest_completed_session(CALENDAR, now)
        expected, candles = validate_daily_rows(
            history,
            CALENDAR,
            latest,
        )

        self.assertEqual(expected, [
            "2026-11-25",
            "2026-11-27",
            "2026-11-30",
            "2026-12-01",
            "2026-12-02",
        ])
        self.assertEqual([candle["sessionDate"] for candle in candles], expected)

    def test_uses_early_close_and_next_session_open(self):
        history = make_history(["2026-11-27"])
        now = datetime.fromisoformat("2026-11-27T13:05:00-05:00")
        latest = get_latest_completed_session(CALENDAR, now)
        expected, candles = validate_daily_rows(history, CALENDAR, latest)

        self.assertEqual(expected, ["2026-11-27"])
        self.assertEqual(candles[0]["nextSessionOpenAt"], "2026-11-30T14:30:00Z")

    def test_exchange_calendar_applies_daylight_saving_to_next_open(self):
        history = make_history(["2026-03-09"])
        now = datetime.fromisoformat("2026-03-09T16:01:00-04:00")
        latest = get_latest_completed_session(CALENDAR, now)
        _, candles = validate_daily_rows(history, CALENDAR, latest)
        self.assertEqual(candles[0]["nextSessionOpenAt"], "2026-03-10T13:30:00Z")

    def test_missing_completed_session_is_rejected(self):
        history = make_history(["2026-11-25", "2026-11-30", "2026-12-01", "2026-12-02"])
        latest = CALENDAR.date_to_session("2026-12-02", direction="none")
        with self.assertRaisesRegex(ValueError, "missing completed XNYS sessions: 2026-11-27"):
            validate_daily_rows(history, CALENDAR, latest)

    def test_duplicate_or_invalid_completed_close_is_rejected(self):
        duplicate = pd.DataFrame(
            {"Close": [100.0, 101.0]},
            index=[
                pd.Timestamp("2026-12-02 00:00:00", tz=EASTERN),
                pd.Timestamp("2026-12-02 00:00:00", tz=EASTERN),
            ],
        )
        latest = CALENDAR.date_to_session("2026-12-02", direction="none")
        with self.assertRaisesRegex(ValueError, "duplicate"):
            validate_daily_rows(duplicate, CALENDAR, latest)

        invalid = make_history(["2026-12-02"], [float("nan")])
        with self.assertRaisesRegex(ValueError, "close is invalid"):
            validate_daily_rows(invalid, CALENDAR, latest)

    def test_unpublished_newest_close_validates_through_prior_session_until_next_open(self):
        dates = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]
        history = make_history(dates, [100.0, 101.0, 102.0, float("nan")])
        latest = CALENDAR.date_to_session("2026-12-03", direction="none")
        evening = datetime.fromisoformat("2026-12-03T20:15:00-05:00")
        effective, expected, candles, awaiting = validate_daily_rows_allowing_close_lag(
            history, CALENDAR, latest, evening,
        )
        self.assertEqual(effective.date().isoformat(), "2026-12-02")
        self.assertEqual(expected, dates[:3])
        self.assertEqual(candles[-1]["close"], 102.0)
        self.assertEqual(awaiting, "2026-12-03")

        missing_row = make_history(dates[:3], [100.0, 101.0, 102.0])
        _, expected, _, awaiting = validate_daily_rows_allowing_close_lag(
            missing_row, CALENDAR, latest, evening,
        )
        self.assertEqual(expected, dates[:3])
        self.assertEqual(awaiting, "2026-12-03")

        next_open = datetime.fromisoformat("2026-12-04T09:30:00-05:00")
        with self.assertRaisesRegex(ValueError, "close is invalid for 2026-12-03"):
            validate_daily_rows_allowing_close_lag(history, CALENDAR, latest, next_open)

    def test_close_lag_allowance_never_covers_an_older_gap(self):
        history = make_history(
            ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"],
            [100.0, float("nan"), 102.0, float("nan")],
        )
        latest = CALENDAR.date_to_session("2026-12-03", direction="none")
        evening = datetime.fromisoformat("2026-12-03T20:15:00-05:00")
        with self.assertRaisesRegex(ValueError, "close is invalid for 2026-12-01"):
            validate_daily_rows_allowing_close_lag(history, CALENDAR, latest, evening)

        gap = make_history(["2026-11-30", "2026-12-02"], [100.0, 102.0])
        with self.assertRaisesRegex(ValueError, "missing completed XNYS sessions: 2026-12-01"):
            validate_daily_rows_allowing_close_lag(gap, CALENDAR, latest, evening)


if __name__ == "__main__":
    unittest.main()
