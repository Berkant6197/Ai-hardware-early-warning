import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from drive_windows import prepare
from train_drive_model import budget, features, load, metrics


class DriveTest(unittest.TestCase):
    def test_follow_up_and_past_only(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'history.zip'
            with ZipFile(path, 'w') as z:
                for day in range(1, 16):
                    rows = ['serial_number,model,failure,smart_197_raw',
                            f'A,HDD,{int(day == 15)},{day}']
                    if day == 1:
                        rows.extend(['B,HDD,0,0', 'C,HDD,1,2', 'D,HDD,0,'])
                    z.writestr(f'2013-01-{day:02}.csv', '\n'.join(rows))
            prepare(path)
            frame = load(path.with_suffix('.npz'))
        self.assertEqual(len(frame), 3)
        self.assertEqual(frame.lead.isna().sum(), 1)
        self.assertEqual(frame.lead.iloc[0], 0)
        last = frame.iloc[-1]
        self.assertEqual((last.lead, last.s197, last.d1_s197, last.d7_s197), (7, 8, 1, 7))
        x = features(frame, {})
        self.assertTrue(x.model_code.isna().all())
        self.assertFalse(set(x) & {'date', 'drive', 'lead', 'rule', 'failure'})

    def test_budget_includes_unknowns_and_is_weekly(self):
        frame = pd.DataFrame(dict(date=['a', 'b', 'a', 'b'], rule=[True, False, False, False],
                                  lead=[7, 0, np.nan, 1]), index=[1, 3, 5, 8])
        flags = budget(frame, np.array([.4, .9, .5, .7]))
        self.assertEqual(flags.tolist(), [False, False, True, False])
        result = metrics(frame, flags)
        self.assertEqual((result['unknown'], result['fp'], result['fn']), (1, 0, 2))


if __name__ == '__main__':
    unittest.main()
