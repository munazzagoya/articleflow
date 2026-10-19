"""Loads article-rules.json and inventory.json into PostgreSQL.
Usage: DATABASE_URL=postgresql://... python load_to_db.py
Requires: pip install psycopg2-binary
"""
import json, os, psycopg2
from psycopg2.extras import Json

conn = psycopg2.connect(os.environ["DATABASE_URL"])
cur = conn.cursor()
cur.execute(open("schema.sql", encoding="utf-8").read())

rules = json.load(open("article-rules.json", encoding="utf-8"))
cur.execute("UPDATE rule_sets SET is_active = FALSE WHERE name = %s", (rules["meta"]["name"],))
cur.execute(
    """INSERT INTO rule_sets (name, version, is_active, content)
       VALUES (%s, %s, TRUE, %s)
       ON CONFLICT (name, version) DO UPDATE SET content = EXCLUDED.content, is_active = TRUE""",
    (rules["meta"]["name"], rules["meta"]["version"], Json(rules)),
)

inv = json.load(open("inventory.json", encoding="utf-8"))
cur.execute("DELETE FROM article_inventory")  # inventory is a full snapshot each time
for a in inv["articles"]:
    cur.execute(
        "INSERT INTO article_inventory (slug, url, title, status, as_of) VALUES (%s,%s,%s,%s,%s)",
        (a["slug"], a["url"], a["title"], a["status"], inv["as_of"]),
    )
conn.commit()
print("rules loaded; inventory rows:", len(inv["articles"]))
