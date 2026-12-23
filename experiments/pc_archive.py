"""Kent Vejrup Madsen, HardwarePerformanceArchive, CC BY 4.0. Public CSV only."""
import hashlib
import json
from pathlib import Path
import re
import tempfile
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

ROOT=Path(tempfile.gettempdir())/"tez-pc-traces"
REV="38f251874b97b45468a2dfc487d30f14a6367b81"
BASE="https://raw.githubusercontent.com/HardwarePerformanceArchive/Archive/"+REV+"/"


def get(url,path):
    subprocess.run(["curl.exe","-fsSL","--max-time","150","--retry","2",url,"-o",str(path)],check=True)


def download(item):
    label,entry=item
    folder=ROOT/"extra" if "--extra" in sys.argv else ROOT
    folder.mkdir(exist_ok=True)
    dest=folder/(label+"-"+entry["path"].split("monitor/")[-1].replace("/","-"))
    def valid():
        if not dest.exists() or dest.stat().st_size!=entry["size"]:
            return False
        h=hashlib.sha1(f"blob {entry['size']}\0".encode())
        with dest.open("rb") as f:
            for block in iter(lambda:f.read(1048576),b""):
                h.update(block)
        return h.hexdigest()==entry["sha"]
    if not valid():
        get(BASE+entry["path"],dest)
    assert valid(),dest
    print(dest.name,flush=True)


if __name__=="__main__":
    ROOT.mkdir(exist_ok=True)
    meta=ROOT.parent/"tez-archive-info.json"
    if not meta.exists():
        get("https://api.github.com/repos/HardwarePerformanceArchive/Archive/git/trees/"+REV+"?recursive=1",meta)
    data=json.loads(meta.read_text(encoding="utf8"))
    assert data["sha"]==REV
    groups=[]
    for label,pattern,n in [("gl","gl553vd/openhardwaremonitor/2023/",24),
                            ("a15","a15/librehardwaremonitor/2024/",15),
                            ("desktop","sabertooth.z87/openhardwaremonitor/2020/",12),
                            ("x556","x556u/openhardwaremonitor/2019/",12)]:
        files=[e for e in data["tree"] if pattern in e["path"] and
               re.search(r"monitor/\d{4}/\d\d/\d\d\.csv$",e["path"]) and 2000000<e["size"]<49000000]
        groups.append([(label,files[round(i*(len(files)-1)/(n-1))]) for i in range(n)])
    tasks=[g[i] for i in range(24) for g in groups if i<len(g)]
    if "--extra" in sys.argv:
        used={e["path"] for _,e in tasks}
        tasks=[]
        for label,pattern,start in [("a15","a15/librehardwaremonitor/","2025/01/01"),
                                    ("desktop","sabertooth.z87/openhardwaremonitor/","2020/05/03"),
                                    ("gl","gl553vd/openhardwaremonitor/","2023/09/26"),
                                    ("x556","x556u/openhardwaremonitor/","2019/07/01")]:
            pool=[e for e in data["tree"] if pattern in e["path"] and e["path"] not in used
                  and e["path"].split(pattern)[1]>=start and e["path"].count("/")==9
                  and e["path"].endswith(".csv") and 2000000<e["size"]<103000000]
            assert pool,label
            n=min(len(pool),6)
            tasks.extend((label,pool[round(i*(len(pool)-1)/max(n-1,1))]) for i in range(n))
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(download,tasks))
