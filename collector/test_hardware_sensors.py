import unittest
from unittest.mock import Mock, patch

from sensors.hardware_sensors import ExtendedSensorCollector


def sensor(name, identifier, value, kind="Temperature"):
    return {"Text": name, "SensorId": identifier, "Value": value, "Type": kind}


class CpuSensorTest(unittest.TestCase):
    def test_cpu_identity_priority_and_decimal_comma(self):
        payload = {"Children": [
            sensor("GPU Core", "/nvidiagpu/0/temperature/0", "80 °C"),
            sensor("CCD1 (Tdie)", "/amdcpu/0/temperature/3", "60,5 °C"),
            sensor("Core (Tctl/Tdie)", "/amdcpu/0/temperature/2", "50,3 °C"),
            sensor("Core (SVI2 TFN)", "/amdcpu/0/voltage/0", "1,356 V", "Voltage"),
        ]}
        with patch("sensors.hardware_sensors.requests.get", return_value=Mock(
            status_code=200, json=lambda: payload,
        )):
            result = ExtendedSensorCollector().collect()
        self.assertEqual(result["cpu_temp_c"], 50.3)
        self.assertEqual(result["cpu_voltage_v"], 1.356)
        self.assertEqual(result["cpu_temp_sensor_id"], "/amdcpu/0/temperature/2")

    def test_gpu_only_does_not_supply_cpu_temperature(self):
        with patch("sensors.hardware_sensors.requests.get", return_value=Mock(
            status_code=200, json=lambda: sensor("CPU Package", "/nvidiagpu/0/temperature/0", "60 °C"),
        )):
            self.assertIsNone(ExtendedSensorCollector().collect()["cpu_temp_c"])
