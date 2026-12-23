import unittest
import numpy as np
import pandas as pd

from component_forecast import weekly, threshold, metrics


class ForecastTests(unittest.TestCase):
    def test_cutoff_never_reads_event_day(self):
        x = np.zeros((2,21), dtype=int)
        x[0,6] = 2
        before = weekly({"total":x},np.array([7,14]),0)
        x[0,7:] = 900
        after = weekly({"total":x},np.array([7,14]),0)
        pd.testing.assert_frame_equal(before,after)
        self.assertEqual(before.total_week.tolist(), [2,0])
        self.assertEqual(before.seen.tolist(), [True,False])
        self.assertEqual(before.target.tolist(), [True,True])

    def test_week_boundaries_and_retirement(self):
        x = np.ones((1,35),dtype=int)
        df = weekly({"total":x},np.array([14]),0)
        self.assertEqual(df.target.tolist(), [False,True])

    def test_budget_ties(self):
        y = np.zeros(100,dtype=bool)
        scores = np.arange(100)//3
        self.assertLessEqual((scores>threshold(scores,y)).sum(),5)

    def test_false_alarms(self):
        m = metrics(np.array([True,True,False,False]),np.array([True,False,True,False]))
        self.assertEqual((m["recall"],m["precision"],m["fpr"]),(.5,.5,.5))


if __name__ == "__main__":
    unittest.main()
