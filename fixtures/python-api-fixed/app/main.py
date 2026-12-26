import os
import re
import secrets
import sqlite3
import subprocess

import yaml
from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

# Fixed: the key comes from the environment, never the code.
WAREHOUSE_API_KEY = os.environ["WAREHOUSE_API_KEY"]

bearer = HTTPBearer()


# Fixed: every route needs the key, and a wrong one is refused.
def require_key(credentials: HTTPAuthorizationCredentials = Depends(bearer)) -> None:
    if not secrets.compare_digest(credentials.credentials, WAREHOUSE_API_KEY):
        raise HTTPException(status_code=401)


app = FastAPI(dependencies=[Depends(require_key)])
db = sqlite3.connect("rates.db", check_same_thread=False)


# Fixed: the value travels apart from the query.
@app.get("/rates")
def rates(lane: str):
    return db.execute("select * from rates where lane = ?", (lane,)).fetchall()


@app.get("/rates/{rate_id}")
def rate(rate_id: int):
    return db.execute("select * from rates where id = ?", (rate_id,)).fetchone()


# Fixed: no shell, and the file name can only be letters, digits, dashes and underscores.
@app.post("/export")
def export(name: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", name):
        raise HTTPException(status_code=400)
    return subprocess.run(["zip", f"exports/{name}.zip", "rates.db"], check=True).returncode


def settings():
    with open("settings.yaml") as file:
        return yaml.safe_load(file)
