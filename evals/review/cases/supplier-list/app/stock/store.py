import os
import sqlite3


def connect():
    db = sqlite3.connect(os.environ["STOCK_DB"])
    db.row_factory = sqlite3.Row
    return db
