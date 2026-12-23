import unittest

from sensors.diagnostics import parse_debugger, parse_drive, decode_nvme
from sensors.drive_risk import sector_warning


class LocalDiagnosticsTest(unittest.TestCase):
    def test_nvme_model_fields_are_distinct_from_windows_error_counters(self):
        log = bytearray(512)
        log[1:3] = (313).to_bytes(2, 'little')
        for offset in (32,48,96,112,128,144,160):
            log[offset:offset+16] = (offset*100).to_bytes(16,'little')
        d = decode_nvme(log)
        self.assertEqual(d['temperature'],40)
        self.assertEqual([d[k] for k in ('unitsRead','unitsWritten','busy','cycles','hours','unsafe','mediaErrors')],
                         [3200,4800,9600,11200,12800,14400,16000])
        self.assertNotIn('writes',d)
        self.assertIsNone(decode_nvme(bytes(512))['temperature'])

    def test_sata_uses_separate_counters(self):
        data = [0]*512
        data[2],data[7],data[8] = 187,2,1
        d = parse_drive(dict(bytes=data, kind='SSD'))
        self.assertEqual(d['ata'],{'187':258})
        self.assertEqual(d['source'],'SATA SMART')
        self.assertIsNone(d['sectorWarning'])

    def test_extracts_only_fixed_fields_from_dump(self):
        result = parse_debugger("""Mini Kernel Dump File
Bugcheck code 00000101
FAULTING_PROCESSOR: 5
PROCESS_NAME: game.exe
IMAGE_NAME: ntkrnlmp.exe
STACK_TEXT: private
""")
        self.assertEqual(result, dict(status='ok', code='0x00000101', process='game.exe',
                                      image='ntkrnlmp.exe', processor='5', limited=True))
        self.assertEqual(parse_debugger('access denied')['status'], 'unreadable')
        self.assertIsNone(parse_debugger('Bugcheck code 101\nIMAGE_NAME: ntoskrnl.wrong.symbols.exe')['image'])

    def test_ata_little_endian_and_no_serial(self):
        data = [0] * 512
        data[2], data[7], data[8] = 197, 2, 1
        row = parse_drive(dict(bytes=data, serial='serial-to-hide', kind='HDD', key='unique'))
        self.assertEqual(row['smart197'], 258)
        self.assertTrue(row['sectorWarning'])
        self.assertNotIn('serial-to-hide', str(row))
        self.assertNotIn('unique', str(row))
        self.assertNotIn('bytes', row)

    def test_unavailable_counter_never_means_zero(self):
        self.assertIsNone(sector_warning(None, None))
        self.assertFalse(sector_warning(0, 0))
        self.assertTrue(sector_warning(None, 2))
        self.assertIsNone(parse_drive(dict(kind='SSD', bytes=[1]*512))['sectorWarning'])
