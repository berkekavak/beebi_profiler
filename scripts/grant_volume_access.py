import os
import sys

sys.path.insert(0, r"D:\dev\BeeBi MDO project\beebi_suite")

from databricks import sql as dbsql
from databricks.sdk.core import Config

SP = "e5b069c0-ed28-41e1-b3c4-7763d3a3c2be"  # suite app service principal (client_id)

GRANTS = [
    f"GRANT READ VOLUME ON VOLUME `workspace`.`default`.`data_upload` TO `{SP}`",
    f"GRANT WRITE VOLUME ON VOLUME `workspace`.`default`.`data_upload` TO `{SP}`",
]

cfg = Config()
host = cfg.host.replace("https://", "").rstrip("/")
wid = os.environ["DATABRICKS_WAREHOUSE_ID"]

conn = dbsql.connect(
    server_hostname=host,
    http_path=f"/sql/1.0/warehouses/{wid}",
    credentials_provider=lambda: cfg.authenticate,
)
with conn.cursor() as cur:
    for stmt in GRANTS:
        print("->", stmt)
        cur.execute(stmt)
    print("\n=== current grants on the volume ===")
    cur.execute("SHOW GRANTS ON VOLUME `workspace`.`default`.`data_upload`")
    for row in cur.fetchall():
        print(row)
print("\nDONE")
