import unittest
from datetime import date, timedelta

from moon1_performance import (
    D, almost_equal, elapsed_years, five_year_windows, holding_series, metrics, replay,
)


def fixture(voo,spxl,opens=None):
    dates=[(date(2020,1,1)+timedelta(days=i)).isoformat() for i in range(len(voo))]
    def bars(closes):
        return [{
            "sessionDate":day,"open":(opens or closes)[i],"close":closes[i],
            "nextSessionOpenAt":f"{(date.fromisoformat(day)+timedelta(days=1)).isoformat()}T14:30:00Z",
        } for i,day in enumerate(dates)]
    return {"expectedSessions":dates,"vooCandles":bars(voo),"spxlCandles":bars(spxl)}


class AuditMathTests(unittest.TestCase):
    def test_buy_and_hold_matches_direct_shares(self):
        data=fixture([100,110,90],[50,80,40])
        got=metrics(holding_series(data,"VOO"))
        self.assertAlmostEqual(got["totalReturn"],-10)
        self.assertAlmostEqual(got["maxDrawdown"],(90/110-1)*100)
        self.assertEqual(got["vooPercent"],100)

    def test_first_open_to_close_is_included(self):
        data=fixture([110],[50],opens=[100])
        result=replay(data)
        self.assertEqual(result["value"],D(110))
        self.assertAlmostEqual(metrics(result["daily"])["totalReturn"],10)

    def test_sma_entry_waits_for_second_close_and_next_open(self):
        data=fixture([100]*100+[120,120,125],[50]*100+[55,60,65])
        result=replay(data)
        self.assertEqual(len(result["signals"]),1)
        self.assertEqual(result["signals"][0]["index"],101)
        self.assertEqual(result["trades"][0]["executionSession"],data["expectedSessions"][102])
        self.assertEqual(result["daily"][101]["position"],"VOO")
        self.assertEqual(result["daily"][102]["position"],"SPXL")

    def test_decline_requires_five_intervals(self):
        data=fixture([100]*8,[100,100,100,100,92,99,98,98])
        # Day 4's decline is not eligible yet, and no other 8% decline exists.
        self.assertEqual(replay(data)["signals"],[])

    def test_exact_breakout_is_not_more_than_one_percent(self):
        data=fixture([100]*9,[100,100,100,100,100,92,90,90,90.9])
        self.assertEqual(replay(data)["signals"],[])

    def test_eighth_percent_decline_and_fifth_confirmation_are_inclusive(self):
        data=fixture([100]*11,[100,100,100,100,100,92,90,90,90,90,91])
        result=replay(data)
        self.assertEqual(len(result["signals"]),1)
        self.assertEqual(result["signals"][0]["index"],10)
        self.assertEqual(result["signals"][0]["reason"],"recovery_override")

    def test_sixth_recovery_session_expires(self):
        data=fixture([100]*12,[100,100,100,100,100,92,90,90,90,90,90,92])
        self.assertEqual(replay(data)["signals"],[])

    def test_normal_entry_has_priority(self):
        data=fixture([100]*100+[120,120],[100]*100+[92,102])
        result=replay(data)
        self.assertEqual(len(result["signals"]),1)
        self.assertEqual(result["signals"][0]["reason"],"sma100")

    def test_rolling_uses_every_eligible_date_and_inherits_equity(self):
        start=date(2010,1,1)
        daily=[{"date":(start+timedelta(days=i)).isoformat(),
                "open":D(100)+i,"close":D(101)+i,"position":"VOO"}
               for i in range(2200)]
        result=five_year_windows({"MOON 1":daily,"VOO buy-and-hold":daily,"SPXL buy-and-hold":daily})
        self.assertEqual(result["count"],374)
        for row in result["windows"]:
            self.assertEqual(row["MOON 1"],row["SPXL buy-and-hold"])
        self.assertEqual(result["beatsSpxlPercent"],0)

    def test_numeric_comparison_rejects_material_drift(self):
        self.assertTrue(almost_equal(D("3135.9027454618044"),3135.9027454618))
        self.assertFalse(almost_equal(D("3135.9027454618044"),3136))

    def test_cagr_uses_actual_early_close_timestamp(self):
        years=elapsed_years(
            {"openAt":"2020-11-27T14:30:00Z"},
            {"closeAt":"2020-11-27T18:00:00Z"},
        )
        self.assertAlmostEqual(years,3.5/(24*365.2425))


if __name__=="__main__":
    unittest.main()
