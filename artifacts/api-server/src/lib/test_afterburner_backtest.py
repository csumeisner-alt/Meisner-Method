import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

import pandas as pd

from fetch_afterburner_backtest import read_symbol


class CalendarFixture:
    tz = ZoneInfo("America/New_York")

    def is_session(self, date):
        return date in ("2024-01-02", "2024-01-03")


class BacktestHistoryProviderTests(unittest.TestCase):
    def test_keeps_yahoo_split_adjusted_prices_without_adjusting_twice(self):
        history = pd.DataFrame(
            {
                "Open": [50.0, 51.0],
                "High": [52.0, 53.0],
                "Low": [49.0, 50.0],
                "Close": [51.0, 52.0],
                "Stock Splits": [0.0, 2.0],
            },
            index=pd.DatetimeIndex(["2024-01-02", "2024-01-03"], tz="America/New_York"),
        )
        with patch("fetch_afterburner_backtest.fetch_chart_history", return_value=history):
            rows = read_symbol("SPXL", CalendarFixture(), pd.Timestamp("2024-01-03"))
        self.assertEqual(rows["2024-01-02"]["close"], 51.0)
        self.assertEqual(rows["2024-01-02"]["high"], 52.0)
        self.assertEqual(rows["2024-01-03"]["close"], 52.0)

    def test_rejects_a_missing_completed_close_instead_of_using_intraday_data(self):
        history = pd.DataFrame(
            {"Open": [50.0], "High": [52.0], "Low": [49.0], "Close": [float("nan")]},
            index=pd.DatetimeIndex(["2024-01-03"], tz="America/New_York"),
        )
        with patch("fetch_afterburner_backtest.fetch_chart_history", return_value=history):
            with self.assertRaisesRegex(ValueError, "latest completed daily candle is incomplete"):
                read_symbol("VOO", CalendarFixture(), pd.Timestamp("2024-01-03"))


if __name__ == "__main__":
    unittest.main()
