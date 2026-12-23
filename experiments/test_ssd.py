import unittest
from tempfile import TemporaryDirectory
from train_ssd import *
from ssd_windows import windows


class SsdTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.lookup = rules()

    def sample(self):
        return pd.DataFrame(dict(date=pd.date_range('2025-01-01',periods=12),
            model='ssd', drive='one', failure=[0]*11+[1], errors=[0]*9+[1,1,55],
            critical=[0]*7+[1]+[0]*4, wear=[20]*8+[90]*4))

    def test_no_future_inputs(self):
        d = self.sample()
        t,x = windows(d,self.lookup)
        d.loc[11,'failure'] = 0
        d.loc[11,'errors'] = 0
        other,y = windows(d,self.lookup)
        pd.testing.assert_frame_equal(x,y.iloc[:-1])
        self.assertEqual(t.lead.tolist(), [0]*4 + [7,6,5,4,3,2,1])
        self.assertTrue(other.lead.tail(7).isna().all())
        self.assertTrue(set(inputs(x)).isdisjoint({'drive','date','model','lead','failure'}))

    def test_missing_followup(self):
        t,x = windows(self.sample().drop(8), self.lookup)
        self.assertTrue(np.isnan(t.lead.iloc[6]))
        self.assertTrue(np.isnan(x.d1_errors.iloc[8]))
        self.assertEqual(t.lead.iloc[-1],1)

    def test_critical_and_rising_error(self):
        t,x = windows(self.sample(), self.lookup)
        self.assertEqual(t.rule.sum(),4)
        self.assertEqual(t.urgent.sum(),2)
        flags = combined(t, np.full(len(t),-100.)) >= 10
        self.assertEqual(np.flatnonzero(flags).tolist(),[7,9])
        result = metric(t,flags)
        self.assertEqual(result['hit_drives'],1)
        self.assertEqual(result['true_days'],2)
        self.assertEqual(result['days_before'][3],1)

    def test_budget_and_no_events(self):
        t = pd.DataFrame(dict(drive=['a']*6, lead=[0]*6,rule=[True]*4+[False]*2))
        score = np.array([.1,.1,.2,.2,.2,.3])
        flags = score >= threshold(t, score)
        self.assertLessEqual(flags.sum(),2)
        self.assertIsNone(metric(t,flags)['recall'])

    def test_reminders_do_not_hide_new_errors(self):
        t = pd.DataFrame(dict(drive=['a']*10, date=pd.date_range('2026-01-01',periods=10),
                              urgent=[False]*8+[True,False]))
        flags = reminders(t,np.ones(10,bool))
        self.assertEqual(np.flatnonzero(flags).tolist(),[0,7,8])
        flags = reminders(t,np.arange(10)!=2)
        self.assertEqual(np.flatnonzero(flags).tolist(),[0,3,8])

    def test_reject_duplicate(self):
        d = self.sample()
        with self.assertRaises(ValueError):
            windows(pd.concat([d,d]),self.lookup)

    def test_nvme_csv_and_reload(self):
        # Only a format and execution check. No fixture goes into benchmark outputs.
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            loaders = []
            for i in range(3):
                d = self.sample().assign(spare=100, hours=np.arange(12), temperature=40, unsafe_shutdowns=1)
                d.date += 20*i*DAY
                file = root / f'{i}.csv'
                d.to_csv(file,index=False)
                loaders.append(lambda p=file: windows(nvme(p),self.lookup))
            run(*loaders,root)
            saved = (root / 'test.json').read_bytes()
            run(*loaders,root,reload=True)
            self.assertEqual(saved,(root / 'test.json').read_bytes())


if __name__ == '__main__':
    unittest.main()
