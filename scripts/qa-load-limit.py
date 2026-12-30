"""Лимит памяти только для дочернего процесса шлюза Windows."""
import os
from pathlib import Path
import sys
from uuid import uuid4

import win32api
import win32con
import win32event
import win32job
import win32process


def main():
    sandbox = Path.cwd().resolve()
    if (len(sys.argv) != 1 or os.getenv('QA_OFFLINE') != '1' or
            sandbox.parent != Path(__file__).resolve().parents[1] / 'qa-report' or
            not sandbox.name.startswith('local-load-')):
        raise RuntimeError("local sandbox only")
    handle = win32api.OpenProcess(
        win32con.PROCESS_SET_QUOTA | win32con.PROCESS_TERMINATE | win32con.SYNCHRONIZE |
        win32con.PROCESS_QUERY_INFORMATION | win32con.PROCESS_VM_READ,
        False, int(sys.stdin.readline()),
    )
    if Path(win32process.GetModuleFileNameEx(handle, 0)).name.lower() != 'node.exe':
        raise RuntimeError("expected Node.js")
    job = win32job.CreateJobObject(None, 'AniPulse-Load-' + uuid4().hex)
    cls = win32job.JobObjectExtendedLimitInformation
    info = win32job.QueryInformationJobObject(job, cls)
    flags = win32job.JOB_OBJECT_LIMIT_PROCESS_MEMORY | win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    info["BasicLimitInformation"]["LimitFlags"] = flags
    info["ProcessMemoryLimit"] = 512 * 1024 * 1024
    win32job.SetInformationJobObject(job, cls, info)
    win32job.AssignProcessToJobObject(job, handle)
    applied = win32job.QueryInformationJobObject(job, cls)
    if (applied["ProcessMemoryLimit"] != info["ProcessMemoryLimit"] or
            applied["BasicLimitInformation"]["LimitFlags"] & flags != flags or
            not win32job.IsProcessInJob(handle, job)):
        raise RuntimeError("limit unavailable")
    (sandbox / "limit-applied").touch(exist_ok=False)
    print("ready", flush=True)
    win32event.WaitForSingleObject(handle, win32event.INFINITE)
    print(win32job.QueryInformationJobObject(job, cls)["PeakProcessMemoryUsed"], flush=True)


if __name__ == "__main__":
    main()
