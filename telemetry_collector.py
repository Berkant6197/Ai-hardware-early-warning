import time
import json
import psutil
import GPUtil
import win32evtlog
import datetime

def get_cpu_telemetry():
    return {
        "usage_percent": psutil.cpu_percent(interval=None),
        "core_usage": psutil.cpu_percent(interval=None, percpu=True),
        "frequency_mhz": psutil.cpu_freq().current if psutil.cpu_freq() else None,
        "logical_cores": psutil.cpu_count(logical=True),
        "physical_cores": psutil.cpu_count(logical=False)
    }

def get_ram_telemetry():
    mem = psutil.virtual_memory()
    return {
        "total_gb": round(mem.total / (1024**3), 2),
        "used_gb": round(mem.used / (1024**3), 2),
        "free_gb": round(mem.available / (1024**3), 2),
        "usage_percent": mem.percent
    }

def get_disk_telemetry():
    disks = []
    for part in psutil.disk_partitions(all=False):
        if 'cdrom' in part.opts or part.fstype == '':
            continue
        try:
            usage = psutil.disk_usage(part.mountpoint)
            disks.append({
                "device": part.device,
                "mountpoint": part.mountpoint,
                "total_gb": round(usage.total / (1024**3), 2),
                "used_gb": round(usage.used / (1024**3), 2),
                "free_gb": round(usage.free / (1024**3), 2),
                "usage_percent": usage.percent
            })
        except PermissionError:
            pass
            
    io_counters = psutil.disk_io_counters()
    io_stats = {
        "read_bytes": io_counters.read_bytes if io_counters else 0,
        "write_bytes": io_counters.write_bytes if io_counters else 0
    }
    return {"partitions": disks, "io_stats": io_stats}

def get_gpu_telemetry():
    gpus = []
    try:
        nvidia_gpus = GPUtil.getGPUs()
        for gpu in nvidia_gpus:
            gpus.append({
                "id": gpu.id,
                "name": gpu.name,
                "load_percent": round(gpu.load * 100, 2),
                "memory_total_mb": gpu.memoryTotal,
                "memory_used_mb": gpu.memoryUsed,
                "memory_free_mb": gpu.memoryFree,
                "temperature_c": gpu.temperature
            })
    except Exception as e:
        pass
    
    return gpus

def get_whea_errors(last_n_seconds=2):
    server = 'localhost'
    logtype = 'System'
    flags = win32evtlog.EVENTLOG_BACKWARDS_READ | win32evtlog.EVENTLOG_SEQUENTIAL_READ
    errors = []
    
    try:
        hand = win32evtlog.OpenEventLog(server, logtype)
        events = win32evtlog.ReadEventLog(hand, flags, 0)
        
        while events:
            for event in events:
                time_gen = event.TimeGenerated
                event_time = datetime.datetime.fromtimestamp(int(time_gen))
                now = datetime.datetime.now()
                diff = now - event_time
                
                if diff.total_seconds() > last_n_seconds:
                    win32evtlog.CloseEventLog(hand)
                    return errors
                    
                if event.SourceName and 'WHEA' in event.SourceName.upper():
                    errors.append({
                        "event_id": event.EventID,
                        "source": event.SourceName,
                        "time": event_time.isoformat()
                    })
            events = win32evtlog.ReadEventLog(hand, flags, 0)
        win32evtlog.CloseEventLog(hand)
    except Exception as e:
        pass
        
    return errors

def collect_all_telemetry():
    return {
        "timestamp": datetime.datetime.now().isoformat(),
        "cpu": get_cpu_telemetry(),
        "ram": get_ram_telemetry(),
        "disk": get_disk_telemetry(),
        "gpu": get_gpu_telemetry(),
        "hardware_errors": get_whea_errors(last_n_seconds=1)
    }

if __name__ == "__main__":
    print("Telemetri toplayıcı başlatıldı. Durdurmak için CTRL+C'ye basın...")
    psutil.cpu_percent()
    try:
        while True:
            data = collect_all_telemetry()
            print(json.dumps(data, indent=2))
            time.sleep(1)
    except KeyboardInterrupt:
        print("Telemetri toplayıcı durduruldu.")
