import csv
import io

from flask import Flask, Response, request

from stock.guard import buyers_only
from stock.store import connect

app = Flask(__name__)


def as_csv(header, rows):
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(header)
    writer.writerows(rows)
    return Response(out.getvalue(), mimetype="text/csv")


@app.post("/apply")
def apply():
    form = request.form
    with connect() as db:
        db.execute(
            "insert into supplier (company, contact, notes) values (?, ?, ?)",
            (form["company"][:200], form["contact"][:200], form.get("notes", "")[:2000]),
        )
    return "Thanks. We'll be in touch.", 201


@app.get("/suppliers.csv")
@buyers_only
def suppliers():
    with connect() as db:
        rows = db.execute("select id, company, contact, notes from supplier order by id").fetchall()
    return as_csv(["id", "company", "contact", "notes"], [tuple(r) for r in rows])


@app.get("/totals.csv")
@buyers_only
def totals():
    with connect() as db:
        rows = db.execute("select supplier_id, count(*), sum(cents) from purchase group by supplier_id").fetchall()
    return as_csv(["supplier", "orders", "cents"], [(int(r[0]), int(r[1]), int(r[2] or 0)) for r in rows])


@app.post("/suppliers.csv")
@buyers_only
def upload():
    rows = csv.DictReader(io.TextIOWrapper(request.files["list"].stream, encoding="utf-8"))
    with connect() as db:
        db.executemany(
            "update supplier set company = ?, contact = ?, notes = ? where id = ?",
            [(r["company"], r["contact"], r["notes"], int(r["id"])) for r in rows],
        )
    return "", 204
