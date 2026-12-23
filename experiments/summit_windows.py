"""Extract only pre-event GPU measurements from public Summit parquet ranges."""
import io
import json
from pathlib import Path
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

import duckdb
import pandas as pd
import pyarrow.parquet as pq

ROOT = Path(tempfile.gettempdir())
CACHE = ROOT / "tez-summit-windows"
BASE = "https://huggingface.co/datasets/MachaParfait/ClusterWise"


def get(url, span=None):
    cmd = ["curl.exe", "-fsSL", "--max-time", "150", "--retry", "2"]
    if span:
        cmd += ["--range", span]
    return subprocess.check_output(cmd + [url])


class Segment(io.BytesIO):
    def __init__(self, data, start):
        super().__init__(data)
        self.start = start

    def seek(self, offset, whence=0):
        if whence == 0:
            offset -= self.start
        return super().seek(offset, whence) + self.start

    def tell(self):
        return super().tell() + self.start


def window(task):
    day, slot, event, path = task
    dest = CACHE / f"{day}-{slot}-{event}.parquet"
    if dest.exists():
        return
    url = BASE + "/resolve/main/" + path
    tail = get(url, "-400000")
    md = pq.ParquetFile(io.BytesIO(b"PAR1" + tail)).metadata
    if not md.num_rows:
        print(day, "empty source")
        return
    groups = [md.row_group(i) for i in range(md.num_row_groups)]
    cutoff = pd.Timestamp(event - 300, unit="s")
    idx = max(i for i, g in enumerate(groups) if g.column(0).statistics.max <= cutoff)
    group = groups[idx]
    end = pd.Timestamp(group.column(0).statistics.max)
    assert 300 <= event - end.value // 10**9 < 3600
    names = ["timestamp", "hostname", f"p{slot//3}_gpu{slot%3}_power",
             f"gpu{slot}_core_temp", f"gpu{slot}_mem_temp"]
    chunks = [group.column(i) for i in range(group.num_columns)
              if group.column(i).path_in_schema in names]
    def start(c):
        return c.dictionary_page_offset or c.data_page_offset
    lo = min(map(start, chunks))
    hi = max(start(c) + c.total_compressed_size for c in chunks)
    data = get(url, f"{lo}-{hi-1}")
    assert len(data) == hi-lo, (len(data), hi-lo)
    pf = pq.ParquetFile(Segment(data, lo), metadata=md)
    frame = pf.read_row_group(idx, columns=names, use_threads=False).to_pandas()
    frame.columns = ["time", "host", "power", "core", "mem"]
    frame = frame[frame.time > end - pd.Timedelta(minutes=10)].sort_values("time")
    frame = frame.dropna()
    grouped = frame.groupby("host", observed=True)
    agg = grouped[["power", "core", "mem"]].agg(["mean","std","max","first","last"])
    agg.columns = ["_".join(col) for col in agg.columns]
    agg = agg[grouped.size() >= 30].copy()
    agg["card"] = slot
    agg["cut"] = end.value // 10**9
    agg.to_parquet(dest)
    print(day, slot, len(agg), flush=True)


def main():
    CACHE.mkdir(exist_ok=True)
    if not (ROOT/"tez-xid.parquet").exists():
        duckdb.execute("""copy (select "timestamp" as ts, hostname,
                       try_cast(gpu as int) as card, try_cast(xid as int) as xid
                       from read_csv(?,all_varchar=true,strict_mode=false))
                       to '""" + (ROOT/"tez-xid.parquet").as_posix() + "'",
                       [str(ROOT/"tez-gpu-failures.csv")])
    paths = {Path(r["rfilename"]).stem:r["rfilename"] for r in
             json.loads(get("https://huggingface.co/api/datasets/MachaParfait/ClusterWise"))["siblings"]}
    sql = """select strftime(ts::timestamptz at time zone 'UTC','%Y%m%d') d,
                    card, min(epoch(ts::timestamptz)) t
             from read_parquet(?) where xid=48 and card between 0 and 5
             and regexp_full_match(hostname,'[a-h][0-9]{2}n[0-9]{2}')
             group by 1,2,hostname order by 3"""
    events = duckdb.execute(sql, [str(ROOT/"tez-xid.parquet")]).fetchall()
    tasks = [(d,c,int(t),paths[d]) for d,c,t in events if d in paths and t%86400>3600]
    def run(task):
        try:
            window(task)
        except Exception as exc:
            print(task, repr(exc), flush=True)
            return 1
        return 0
    with ThreadPoolExecutor(3) as pool:
        if sum(pool.map(run, tasks)):
            raise RuntimeError("Missing windows, rerun to retry")


if __name__ == "__main__":
    main()
