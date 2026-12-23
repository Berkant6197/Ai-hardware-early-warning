import unittest
import numpy as np
import pandas as pd
from thermal_transfer import windows


class ThermalTests(unittest.TestCase):
    def setUp(self):
        self.data=pd.DataFrame(dict(timestamp=pd.date_range("2021-01-01",periods=56,freq="15min",tz="UTC"),
                                    value=0,dimm0_temp_avg=np.arange(56)+20,
                                    p0_core0_temp_avg=50,gpu0_core_temp_avg=40))
        self.data.loc[52,"value"]=2

    def test_future_temperature_cannot_enter_features(self):
        before=windows(self.data)
        self.assertEqual(before.target.sum(),3)
        self.assertEqual(before.loc[before.target & (before.part=="RAM"),"last"].item(),71)
        self.data.loc[52:,"dimm0_temp_avg"]=1
        pd.testing.assert_frame_equal(before,windows(self.data))

    def test_unknown_future_is_censored(self):
        self.data.loc[53,"value"]=3
        self.assertFalse(windows(self.data).target.any())

    def test_ongoing_incident_is_not_a_new_event(self):
        self.data.loc[51,"value"]=2
        observed=windows(self.data)
        self.assertEqual(list(observed.index[observed.target]),[self.data.timestamp[47]]*3)
        self.assertNotIn(self.data.timestamp[51],observed.index)


if __name__=="__main__":
    unittest.main()
