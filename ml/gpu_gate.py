import ctypes
import os
import shutil
import subprocess
import tempfile
import time
from collections.abc import Iterator
from contextlib import contextmanager
from ctypes import wintypes
from pathlib import Path
from typing import Any, NamedTuple

GPU_WAIT_SECONDS = 15
EXIT_SECONDS = 10
REMOVE_SECONDS = 10
MUTEX_NAME = r"Global\VisualAgentInference8787-v1"
TEMP_PREFIXES = ("visual-vlm-", "visual-sd-")


class GpuBusy(RuntimeError):
    pass


class CleanupError(OSError):
    pass


class NativeProcess(NamedTuple):
    child: subprocess.Popen[bytes]
    directory: Path


def win_function(library: str, name: str, restype: Any, *argtypes: Any) -> Any:
    function = getattr(ctypes.WinDLL(library, use_last_error=True), name)
    function.restype = restype
    function.argtypes = argtypes
    return function


def kernel(name: str, restype: Any, *argtypes: Any) -> Any:
    return win_function("kernel32", name, restype, *argtypes)


def close_handle(handle: int) -> None:
    kernel("CloseHandle", wintypes.BOOL, wintypes.HANDLE)(handle)


@contextmanager
def gpu_admission(timeout: float = GPU_WAIT_SECONDS) -> Iterator[None]:
    if os.name != "nt":
        raise OSError("Visual Agent GPU admission requires Windows")
    create = kernel("CreateMutexW", wintypes.HANDLE, wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR)
    wait = kernel("WaitForSingleObject", wintypes.DWORD, wintypes.HANDLE, wintypes.DWORD)
    release = kernel("ReleaseMutex", wintypes.BOOL, wintypes.HANDLE)
    handle = create(None, False, MUTEX_NAME)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        status = wait(handle, int(timeout * 1000))
        if status == 258:
            raise GpuBusy("GPU inference admission timed out")
        if status not in (0, 128):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            yield
        finally:
            if not release(handle):
                raise ctypes.WinError(ctypes.get_last_error())
    finally:
        close_handle(handle)


class BasicJobLimits(ctypes.Structure):
    _fields_ = [
        ("process_time", ctypes.c_int64),
        ("job_time", ctypes.c_int64),
        ("flags", wintypes.DWORD),
        ("minimum_working_set", ctypes.c_size_t),
        ("maximum_working_set", ctypes.c_size_t),
        ("active_processes", wintypes.DWORD),
        ("affinity", ctypes.c_size_t),
        ("priority", wintypes.DWORD),
        ("scheduling", wintypes.DWORD),
    ]


class JobLimits(ctypes.Structure):
    _fields_ = [
        ("basic", BasicJobLimits),
        ("io_counters", ctypes.c_uint64 * 6),
        ("process_memory", ctypes.c_size_t),
        ("job_memory", ctypes.c_size_t),
        ("peak_process_memory", ctypes.c_size_t),
        ("peak_job_memory", ctypes.c_size_t),
    ]


def attach_and_resume(job: int, pid: int) -> None:
    open_process = kernel("OpenProcess", wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    assign = kernel("AssignProcessToJobObject", wintypes.BOOL, wintypes.HANDLE, wintypes.HANDLE)
    resume = win_function("ntdll", "NtResumeProcess", wintypes.LONG, wintypes.HANDLE)
    handle = open_process(0x0800 | 0x0100 | 0x0001, False, pid)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if not assign(job, handle):
            raise ctypes.WinError(ctypes.get_last_error())
        if resume(handle) != 0:
            raise OSError("Could not resume the inference process")
    finally:
        close_handle(handle)


class JobAccounting(ctypes.Structure):
    _fields_ = [
        ("times", ctypes.c_int64 * 4),
        ("page_faults", wintypes.DWORD),
        ("total_processes", wintypes.DWORD),
        ("active_processes", wintypes.DWORD),
        ("terminated_processes", wintypes.DWORD),
    ]


def create_job() -> int:
    create = kernel("CreateJobObjectW", wintypes.HANDLE, wintypes.LPVOID, wintypes.LPCWSTR)
    configure = kernel(
        "SetInformationJobObject",
        wintypes.BOOL,
        wintypes.HANDLE,
        ctypes.c_int,
        wintypes.LPVOID,
        wintypes.DWORD,
    )
    job = create(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    limits = JobLimits()
    limits.basic.flags = 0x2000
    if not configure(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
        error = ctypes.WinError(ctypes.get_last_error())
        close_handle(job)
        raise error
    return int(job)


class JobProcessList(ctypes.Structure):
    _fields_ = [
        ("assigned", wintypes.DWORD),
        ("listed", wintypes.DWORD),
        ("ids", ctypes.c_size_t * 64),
    ]


def query_job(job: int, kind: int, info: ctypes.Structure) -> None:
    query = kernel(
        "QueryInformationJobObject",
        wintypes.BOOL,
        wintypes.HANDLE,
        ctypes.c_int,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.LPDWORD,
    )
    if not query(job, kind, ctypes.byref(info), ctypes.sizeof(info), None):
        error = ctypes.get_last_error()
        if error != 234:
            raise ctypes.WinError(error)


def job_process_handles(job: int) -> list[int]:
    open_process = kernel("OpenProcess", wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    in_job = kernel(
        "IsProcessInJob", wintypes.BOOL, wintypes.HANDLE, wintypes.HANDLE, ctypes.POINTER(wintypes.BOOL)
    )
    processes = JobProcessList()
    query_job(job, 3, processes)
    handles: list[int] = []
    for pid in processes.ids[: processes.listed]:
        handle = open_process(0x00100000 | 0x1000, False, pid)
        if not handle:
            continue
        member = wintypes.BOOL()
        if in_job(handle, job, ctypes.byref(member)) and member:
            handles.append(int(handle))
        else:
            close_handle(handle)
    return handles


def stop_job(job: int, deadline: float) -> None:
    terminate = kernel("TerminateJobObject", wintypes.BOOL, wintypes.HANDLE, wintypes.UINT)
    wait = kernel("WaitForSingleObject", wintypes.DWORD, wintypes.HANDLE, wintypes.DWORD)
    handles = job_process_handles(job)
    try:
        if not terminate(job, 1):
            raise ctypes.WinError(ctypes.get_last_error())
        for handle in handles:
            remaining = max(0, int((deadline - time.monotonic()) * 1000))
            if wait(handle, remaining) != 0:
                raise CleanupError("Native inference processes did not exit")
        accounting = JobAccounting()
        while True:
            query_job(job, 1, accounting)
            if accounting.active_processes == 0:
                return
            if time.monotonic() >= deadline:
                raise CleanupError(
                    f"{accounting.active_processes} native inference processes did not exit"
                )
            time.sleep(0.05)
    finally:
        for handle in handles:
            close_handle(handle)


def remove_tree(directory: Path, deadline: float) -> None:
    delay = 0.05
    while True:
        try:
            shutil.rmtree(directory)
            return
        except FileNotFoundError:
            return
        except PermissionError as error:
            if time.monotonic() + delay >= deadline:
                raise CleanupError(
                    f"Could not remove native work directory {directory.name}"
                ) from error
            time.sleep(delay)
            delay = min(delay * 2, 1.0)


def release_native(job: int | None, child: subprocess.Popen[bytes] | None, directory: Path) -> None:
    failure: OSError | None = None
    deadline = time.monotonic() + EXIT_SECONDS
    if job is not None:
        try:
            stop_job(job, deadline)
        except OSError as error:
            failure = error
        finally:
            close_handle(job)
    if child is not None:
        try:
            if child.poll() is None:
                child.kill()
            child.wait(timeout=max(0.1, deadline - time.monotonic()))
        except (OSError, subprocess.TimeoutExpired):
            failure = failure or CleanupError("Native inference process did not exit")
    try:
        remove_tree(directory, time.monotonic() + REMOVE_SECONDS)
    except OSError as error:
        failure = failure or error
    if failure is not None:
        raise failure


@contextmanager
def admitted_process(
    args: list[str], env: dict[str, str], prefix: str, *, reference_png: bytes | None = None
) -> Iterator[NativeProcess]:
    if prefix not in TEMP_PREFIXES:
        raise ValueError("Unknown native work directory prefix")
    with gpu_admission():
        directory = Path(tempfile.mkdtemp(prefix=prefix))
        job: int | None = None
        child: subprocess.Popen[bytes] | None = None
        try:
            if reference_png is not None:
                (directory / "reference.png").write_bytes(reference_png)
            job = create_job()
            # A suspended child cannot load a model before kill-on-close is in place.
            child = subprocess.Popen(
                args,
                cwd=directory,
                env=env,
                creationflags=0x0004,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            attach_and_resume(job, child.pid)
            yield NativeProcess(child, directory)
        except BaseException as error:
            try:
                release_native(job, child, directory)
            except OSError as cleanup:
                error.add_note(f"Native cleanup also failed: {cleanup}")
            raise
        release_native(job, child, directory)
