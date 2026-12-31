import multiprocessing
import os
import signal
import threading
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException

from .config import Config
from .engine import OrbitDataError, simulate, simulate_metrics

# Simulations hold Python's lock, so only separate processes run at the same time.
WORKERS = min(4, max(1, (os.cpu_count() or 1) - 1))
pool: ProcessPoolExecutor | None = None
pool_lock = threading.Lock()


def _start_worker():
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # Ctrl+C is handled by the server
    # Without this, workers stay behind when the server is killed.
    parent = multiprocessing.parent_process()
    threading.Thread(target=lambda: (parent.join(), os._exit(0)), daemon=True).start()


def _submit(config: Config):
    """Start the workers on first use, so ordinary runs do not pay for them."""
    global pool
    with pool_lock:
        if pool is None:
            pool = ProcessPoolExecutor(WORKERS, initializer=_start_worker)
        return pool, pool.submit(simulate_metrics, config)


def _drop(broken: ProcessPoolExecutor):
    global pool
    with pool_lock:
        if pool is broken:
            pool = None


@asynccontextmanager
async def lifespan(_):
    yield
    if pool:
        pool.shutdown(cancel_futures=True)


app = FastAPI(title="NTN Handover Simulator", lifespan=lifespan)


def _unusable(error: OrbitDataError) -> HTTPException:
    """Reported like any other invalid setting."""
    return HTTPException(422, [{"loc": ["body"], "msg": str(error)}])


@app.post("/api/simulate")
def run(config: Config) -> dict:
    try:
        return simulate(config)
    except OrbitDataError as error:
        raise _unusable(error)


@app.post("/api/metrics")
def metrics(config: Config) -> dict:
    """Only the metrics of a run. Several requests are computed at the same time."""
    used = None
    try:
        used, future = _submit(config)
        return future.result()
    except OrbitDataError as error:
        raise _unusable(error)
    except BrokenProcessPool:  # a worker died, most likely from lack of memory
        _drop(used)
        raise HTTPException(503, "A simulation process stopped unexpectedly.")
