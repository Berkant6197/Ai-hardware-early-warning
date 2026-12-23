import unittest
import pandas as pd
import numpy as np
from nvme_reports import parse
from nvme_followup import pairs, inputs, FEATURES
from ssd_transfer import fleet_flags, indicators, COUNTERS


class TransferTests(unittest.TestCase):
    def test_parser(self):
        row = parse("Local Time is: Sun May  7 12:28:40 2023 UTC\n"
                    "SMART overall-health self-assessment test result: FAILED!\n"
                    "Critical Warning: 0x04\nMedia and Data Integrity Errors: 1,024\n")
        self.assertEqual((row['failed'],row['critical'],row['errors']),(1,4,1024))
        self.assertIsNone(parse("Critical Warning: 0x04"))

    def test_matching(self):
        first = pd.DataFrame(dict(model='abc',drive=list('abcdef'),date=pd.Timestamp('2022-01-01'),
                                  hours=100,errors=2,critical=0,failed=[0,0,0,0,0,1]))
        later = first.assign(hours=[200,10,200,200,200,200],errors=[3,3,0,3,3,3],
                             model=['abc','abc','abc','other','abc','abc'],date=pd.Timestamp('2022-02-01'))
        later.loc[4,'date'] = pd.Timestamp('2021-12-31')
        self.assertEqual(pairs(first,later).drive.tolist(),['a'])

    def test_no_later_features(self):
        d = pd.DataFrame([{key:1 for key in FEATURES}])
        pd.testing.assert_frame_equal(inputs(d),inputs(d.assign(later_failed=1,later_hours=123)))
        x = pd.DataFrame([{f's{k}':np.nan for k in COUNTERS}])
        self.assertFalse(indicators(x.assign(failure=1)).values.any())

    def test_priority(self):
        t = pd.DataFrame(dict(date=['x']*3,rule=[True,False,True],urgent=[True,False,False]))
        flags = fleet_flags(t,np.array([-9.,8.,1.]),.5)
        self.assertEqual(flags.tolist(),[True,False,False])


if __name__ == '__main__':
    unittest.main()
