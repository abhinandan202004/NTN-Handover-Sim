from fastapi import FastAPI, HTTPException

from .config import Config
from .engine import OrbitDataError, simulate

app = FastAPI(title="NTN Handover Simulator")


@app.post("/api/simulate")
def run(config: Config) -> dict:
    try:
        return simulate(config)
    except OrbitDataError as error:  # reported like any other invalid setting
        raise HTTPException(422, [{"loc": ["body"], "msg": str(error)}])
