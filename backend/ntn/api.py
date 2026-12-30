from fastapi import FastAPI

from .config import Config
from .engine import simulate

app = FastAPI(title="NTN Handover Simulator")


@app.post("/api/simulate")
def run(config: Config) -> dict:
    return simulate(config)
