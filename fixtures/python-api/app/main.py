import sqlite3
import subprocess

import yaml
from fastapi import FastAPI

app = FastAPI()
db = sqlite3.connect("rates.db", check_same_thread=False)

# Planted: a password in the code.
WAREHOUSE_API_KEY = "q7Vx2Lm9Rt4Kz8Wp3Yb6Nc1Hd5Js0Fg2"


# Planted for Milestone 2: no sign-in. Planted now: the lane goes straight into the query.
@app.get("/rates")
def rates(lane: str):
    return db.execute(f"select * from rates where lane = '{lane}'").fetchall()


# Planted for Milestone 2: no sign-in. Safe: the value travels apart from the query.
@app.get("/rates/{rate_id}")
def rate(rate_id: int):
    return db.execute("select * from rates where id = ?", (rate_id,)).fetchone()


# Planted: a shell runs whatever is in the file name. Planted for Milestone 2: no sign-in.
@app.post("/export")
def export(name: str):
    return subprocess.run(f"zip exports/{name}.zip rates.db", shell=True, check=True).returncode


# Safe: safe_load can't run code.
def settings():
    with open("settings.yaml") as file:
        return yaml.safe_load(file)
