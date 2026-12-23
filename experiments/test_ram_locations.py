import unittest
import numpy as np
from ram_locations import aggregate,KEYS,START
from ram_spatial_model import spatial


class LocationTests(unittest.TestCase):
    def test_returning_row_in_same_bank(self):
        lines=[",".join(KEYS)]
        for day,bank,addr in [(0,1,100),(0,1,100),(1,1,101),(1,2,102),(30,1,100)]:
            lines.append(f"{START+day*86400},0,0,{bank},5,{addr}")
        z,totals=aggregate([("\n".join(lines)+"\n").encode()])
        self.assertEqual(totals.sum(),5)
        self.assertEqual(z[0].tolist(),[1,1,1,2,2,2,0,0,0])
        self.assertEqual(z[1].tolist(),[2,2,2,1,1,1,1,1,0])
        self.assertEqual(z[30,6:].sum(),0)

    def test_alarm_day_not_available(self):
        x=np.ones((2,152))
        z=np.zeros((2,152,9))
        before=spatial(x,z,9)[1]
        x[:,9:]=500
        z[:,9:]=99
        np.testing.assert_array_equal(before,spatial(x,z,9)[1])


if __name__=="__main__":
    unittest.main()
