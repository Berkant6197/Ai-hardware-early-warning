import unittest
from pc_warning_test import np,pd,session,max_hits_at_budget,operating


class PCReplayTest(unittest.TestCase):
    def setUp(self):
        self.rows=pd.DataFrame(dict(load=80,w=25,ram=50,gt=60,gl=75,gc=1000,gw=60,
            rpm=500,ctrl=50,ct=70,cc=3000,source="s",device="pc"),
            index=pd.date_range("2025-01-01",periods=13,freq="10s"))

    def get(self,key):
        return next(item[1:] for item in session(self.rows) if item[0]==key)

    def test_no_leakage(self):
        before=self.get("ct")
        self.rows.iloc[7:,self.rows.columns.get_loc("ct")]=90
        after=self.get("ct")
        np.testing.assert_array_equal(before[0],after[0])
        self.assertEqual(before[1].tolist(),[False])
        self.assertEqual(after[1].tolist(),[True])
        self.assertEqual(after[3].tolist(),[10])

    def test_no_gap_bridging(self):
        self.rows=self.rows.drop(self.rows.index[6])
        self.assertFalse(len(self.get("gt")[1]))

    def test_normal_load_change(self):
        self.rows.loc[self.rows.index[7:],["load","cc"]]=[20,1000]
        self.assertFalse(self.get("cc")[1][0])
        self.rows.loc[self.rows.index[7:],"load"]=80
        self.assertTrue(self.get("cc")[1][0])

    def test_ties_and_zero_budget(self):
        y=np.array([True,True,False,False])
        score=np.array([.9,.6,.6,.3])
        self.assertEqual(max_hits_at_budget(y,score,0),1)
        self.assertEqual(max_hits_at_budget(y,score,1),2)
        self.assertFalse((score[~y]>operating(y,score)).any())


if __name__=="__main__":
    unittest.main()
