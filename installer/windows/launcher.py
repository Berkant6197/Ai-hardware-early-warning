"""Launch the installed monitor and own its local backend and collector."""

import argparse
import hashlib
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import subprocess
import sys
import time

import win32api
import win32con
import win32event
import win32job
import psutil


def child_environment(data, ready_file):
    env = os.environ.copy()
    for key in ("NODE_OPTIONS", "NODE_PATH", "PYTHONHOME", "PYTHONPATH", "DONANIM_GEMINI_API_KEY"):
        env.pop(key, None)
    env.update(
        BIND_HOST="127.0.0.1",
        PORT="0",
        DB_TYPE="sqlite",
        SQLITE_PATH=str(data / "telemetry.sqlite"),
        TELEMETRY_BUFFER_DB_PATH=str(data / "collector-buffer.sqlite"),
        LLM_PROVIDER="rag-local",
        GEMINI_API_KEY="",
        OPENAI_API_KEY="",
        DONANIM_READY_FILE=str(ready_file),
        NO_PROXY="127.0.0.1,localhost",
    )
    return env


def backend_environment(env):
    key = os.getenv("DONANIM_GEMINI_API_KEY", "").strip()
    return dict(env, LLM_PROVIDER="auto" if key else "rag-local", GEMINI_API_KEY=key)


def start_child(job, command, directory, env, stdout, stderr, stdin):
    process = subprocess.Popen(
        [str(item) for item in command],
        cwd=directory,
        env=env,
        creationflags=subprocess.CREATE_NO_WINDOW,
        stdin=stdin,
        stdout=stdout,
        stderr=stderr,
    )
    try:
        handle = win32api.OpenProcess(
            win32con.PROCESS_SET_QUOTA | win32con.PROCESS_TERMINATE, False, process.pid
        )
        try:
            win32job.AssignProcessToJobObject(job, handle)
        finally:
            handle.Close()
    except Exception:
        process.kill()
        process.wait()
        raise
    return process


def stop_child(process):
    if process is None or process.poll() is not None:
        return
    if process.stdin:
        process.stdin.close()
        try:
            process.wait(timeout=8)
            return
        except subprocess.TimeoutExpired:
            pass
    process.terminate()
    process.wait(timeout=3)


def wait_for_port(backend, ready_file, stop_event):
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        if win32event.WaitForSingleObject(stop_event, 150) == win32event.WAIT_OBJECT_0:
            return None
        if backend.poll() is not None:
            raise RuntimeError(f"Sunucu kapandı (çıkış kodu {backend.returncode}).")
        try:
            port = int(ready_file.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            continue
        if 0 < port <= 65535:
            return port
    raise RuntimeError("Yerel sunucu zamanında başlatılamadı.")


def start_sensors(job, app, env):
    if any((p.info.get("name") or "").casefold() == "librehardwaremonitor.exe"
           for p in psutil.process_iter(["name"])):
        return
    folder = app / "sensors"
    start_child(job, [folder / "LibreHardwareMonitor.exe"], folder, env,
                subprocess.DEVNULL, subprocess.DEVNULL, subprocess.DEVNULL)


def open_dashboard(job, app, data, port, env):
    folder = app / "panel"
    panel_env = env.copy()
    panel_env.pop("ELECTRON_RUN_AS_NODE", None)
    start_child(job, [folder / "DonanimPanel.exe", f"--monitor-port={port}",
                      f"--user-data-dir={data / 'desktop-profile'}"], folder, panel_env,
                subprocess.DEVNULL, subprocess.DEVNULL, subprocess.DEVNULL)


def supervise(app, data, stop_event, open_event, launch_panel):
    ready_file = data / "server-port.txt"
    ready_file.unlink(missing_ok=True)
    env = child_environment(data, ready_file)
    job = win32job.CreateJobObject(None, "")
    limits = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
    limits["BasicLimitInformation"]["LimitFlags"] |= win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    win32job.SetInformationJobObject(job, win32job.JobObjectExtendedLimitInformation, limits)
    backend = collector = None
    try:
        with (data / "backend.log").open("wb") as backend_log, (data / "collector.log").open("wb") as collector_log:
            try:
                start_sensors(job, app, env)
            except (OSError, psutil.Error, win32api.error):
                logging.exception("LibreHardwareMonitor başlatılamadı")
            backend = start_child(
                job, (app / "runtime" / "node.exe", app / "backend" / "dist" / "main.js"),
                app / "backend", backend_environment(env), backend_log, subprocess.STDOUT, subprocess.PIPE,
            )
            port = wait_for_port(backend, ready_file, stop_event)
            if port is None:
                return
            url = f"http://127.0.0.1:{port}/"
            collector = start_child(
                job, (app / "collector" / "collector.exe", "--api-url", url + "api/telemetry"),
                data, env, subprocess.DEVNULL, collector_log, subprocess.DEVNULL,
            )
            if launch_panel:
                open_dashboard(job, app, data, port, env)
            while True:
                result = win32event.WaitForMultipleObjects((stop_event, open_event), False, 700)
                if result == win32event.WAIT_OBJECT_0:
                    return
                if result == win32event.WAIT_OBJECT_0 + 1:
                    open_dashboard(job, app, data, port, env)
                if backend.poll() is not None or collector.poll() is not None:
                    raise RuntimeError("Donanım İzleyici servislerinden biri kapandı.")
    finally:
        try:
            stop_child(collector)
        finally:
            try:
                stop_child(backend)
            finally:
                job.Close()
                ready_file.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser()
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--background", action="store_true")
    actions.add_argument("--stop", action="store_true")
    args = parser.parse_args()
    app = Path(sys.executable).resolve().parent
    data = Path(os.getenv("DONANIM_DATA_DIR") or Path(os.environ["LOCALAPPDATA"]) / "DonanimIzleyici").resolve()
    key = hashlib.sha256(os.path.normcase(str(data)).encode()).hexdigest()[:24]
    name = f"Local\\DonanimIzleyici-{key}"
    mutex = win32event.CreateMutex(None, False, name)
    stop = win32event.CreateEvent(None, True, False, name + "-stop")
    open_panel = win32event.CreateEvent(None, False, False, name + "-open")
    acquired = False
    try:
        result = win32event.WaitForSingleObject(mutex, 0)
        acquired = result in (win32event.WAIT_OBJECT_0, win32event.WAIT_ABANDONED)
        if args.stop:
            if not acquired:
                win32event.SetEvent(stop)
                result = win32event.WaitForSingleObject(mutex, 18000)
                acquired = result in (win32event.WAIT_OBJECT_0, win32event.WAIT_ABANDONED)
            return 0 if acquired else 1
        if not acquired:
            if not args.background:
                win32event.SetEvent(open_panel)
            return 0

        win32event.ResetEvent(stop)
        data.mkdir(parents=True, exist_ok=True)
        logging.basicConfig(
            handlers=[RotatingFileHandler(data / "launcher.log", maxBytes=262144, backupCount=1, encoding="utf-8")]
        )
        supervise(app, data, stop, open_panel, not args.background)
        return 0
    except Exception as error:
        logging.exception("Launcher failure")
        if not args.background and not args.stop:
            win32api.MessageBox(0, f"{error}\nGünlük klasörü: {data}", "Donanım İzleyici", win32con.MB_ICONERROR)
        return 1
    finally:
        if acquired:
            win32event.ReleaseMutex(mutex)
        open_panel.Close()
        stop.Close()
        mutex.Close()


if __name__ == "__main__":
    sys.exit(main())
