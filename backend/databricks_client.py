"""Databricks data-access layer.

Lifted from the original Streamlit ``app.py``. Streamlit's ``@st.cache_resource``
and ``@st.cache_data`` decorators are replaced with explicit module-level caches
so the same connection / listing / table-read behaviour is preserved in a
stateless REST backend.
"""

from __future__ import annotations

import io
import os
import threading
import time
from functools import lru_cache
from typing import Callable

import numpy as np
import pandas as pd
from databricks import sql as dbsql
from databricks.sdk import WorkspaceClient
from databricks.sdk.core import Config, oauth_service_principal


class DatabricksNotConfigured(RuntimeError):
    """Raised when the app is not bound to a SQL Warehouse."""


def warehouse_id() -> str:
    wid = os.environ.get("DATABRICKS_WAREHOUSE_ID")
    if not wid:
        raise DatabricksNotConfigured(
            "DATABRICKS_WAREHOUSE_ID is not set. Bind a SQL Warehouse to this app "
            "via the Resources tab and redeploy."
        )
    return wid


# ---------- connection helpers (singletons, like @st.cache_resource) ----------
@lru_cache(maxsize=1)
def get_workspace_client() -> WorkspaceClient:
    return WorkspaceClient()


@lru_cache(maxsize=1)
def get_sql_connection():
    cfg = Config()
    host = cfg.host.replace("https://", "").rstrip("/")

    def cred_provider():
        # On Databricks Apps the injected service principal has client_id/secret,
        # so use the OAuth M2M flow (the path the deployed app relies on). For
        # local dev / other auth (PAT, user OAuth) fall back to the SDK's unified
        # auth so the same code can be exercised end-to-end off-platform.
        if getattr(cfg, "client_id", None) and getattr(cfg, "client_secret", None):
            return oauth_service_principal(cfg)
        return cfg.authenticate

    return dbsql.connect(
        server_hostname=host,
        http_path=f"/sql/1.0/warehouses/{warehouse_id()}",
        credentials_provider=cred_provider,
        # Databricks Apps run in a sandbox with restricted network egress and
        # cannot reach the external cloud-storage host that Cloud Fetch returns
        # pre-signed URLs for (*.storage.cloud.databricks.com -> Connection
        # refused). Force results to stream inline through the SQL endpoint.
        use_cloud_fetch=False,
    )


# ---------- small TTL cache (replaces @st.cache_data(ttl=...)) ----------
class _TTLCache:
    def __init__(self, ttl: float):
        self.ttl = ttl
        self._store: dict = {}
        self._lock = threading.Lock()

    def get_or(self, key, fn: Callable):
        now = time.time()
        with self._lock:
            hit = self._store.get(key)
            if hit and now - hit[0] < self.ttl:
                return hit[1]
        val = fn()
        with self._lock:
            self._store[key] = (now, val)
        return val


_listing_cache = _TTLCache(ttl=300)


def list_catalogs() -> list[str]:
    def _fetch():
        w = get_workspace_client()
        return sorted({c.name for c in w.catalogs.list() if c.name})

    return _listing_cache.get_or(("catalogs",), _fetch)


def list_schemas(catalog: str) -> list[str]:
    def _fetch():
        w = get_workspace_client()
        return sorted({s.name for s in w.schemas.list(catalog_name=catalog) if s.name})

    return _listing_cache.get_or(("schemas", catalog), _fetch)


def list_tables(catalog: str, schema: str) -> list[str]:
    def _fetch():
        w = get_workspace_client()
        return sorted(
            {
                t.name
                for t in w.tables.list(catalog_name=catalog, schema_name=schema)
                if t.name
            }
        )

    return _listing_cache.get_or(("tables", catalog, schema), _fetch)


# ---------- table reads (cached DataFrames, like @st.cache_data(ttl=600)) ----------
_DF_TTL = 600
_DF_MAX = 4
_df_cache: dict = {}
_df_lock = threading.Lock()


def _query_table(catalog: str, schema: str, table: str, limit: int) -> pd.DataFrame:
    fqn = f"`{catalog}`.`{schema}`.`{table}`"
    q = f"SELECT * FROM {fqn}"
    if limit and limit > 0:
        q += f" LIMIT {int(limit)}"
    conn = get_sql_connection()
    with conn.cursor() as cur:
        cur.execute(q)
        return cur.fetchall_arrow().to_pandas()


def read_table(catalog: str, schema: str, table: str, limit: int) -> pd.DataFrame:
    """Read a Unity Catalog table into a DataFrame, with a small TTL + LRU cache.

    The same loaded frame is reused across /load, /profile and /column calls so a
    wide table is not re-read from the warehouse on every UI interaction.
    """
    key = (catalog, schema, table, int(limit))
    now = time.time()
    with _df_lock:
        hit = _df_cache.get(key)
        if hit and now - hit[0] < _DF_TTL:
            return hit[1]
    df = _query_table(catalog, schema, table, limit)
    with _df_lock:
        _df_cache[key] = (now, df)
        if len(_df_cache) > _DF_MAX:
            oldest = min(_df_cache, key=lambda k: _df_cache[k][0])
            _df_cache.pop(oldest, None)
    return df


# ---------- writing an ML-ready summary back to a Delta table ----------
def _spark_type(s: pd.Series) -> str:
    if pd.api.types.is_bool_dtype(s):
        return "BOOLEAN"
    if pd.api.types.is_integer_dtype(s):
        return "BIGINT"
    if pd.api.types.is_float_dtype(s):
        return "DOUBLE"
    if pd.api.types.is_datetime64_any_dtype(s):
        return "TIMESTAMP"
    return "STRING"


def _to_native_write(v):
    if v is None:
        return None
    if isinstance(v, float) and np.isnan(v):
        return None
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, np.floating):
        return None if np.isnan(v) else float(v)
    if isinstance(v, np.bool_):
        return bool(v)
    try:
        if pd.isna(v):
            return None
    except (TypeError, ValueError):
        pass
    return v


def write_summary_table(df: pd.DataFrame, fqn: str) -> int:
    conn = get_sql_connection()
    col_defs = ", ".join(f"`{c}` {_spark_type(df[c])}" for c in df.columns)
    with conn.cursor() as cur:
        cur.execute(f"CREATE OR REPLACE TABLE {fqn} ({col_defs}) USING DELTA")
        if df.empty:
            return 0
        placeholders = ", ".join(["?"] * len(df.columns))
        rows = [
            tuple(_to_native_write(v) for v in tup)
            for tup in df.itertuples(index=False, name=None)
        ]
        cur.executemany(f"INSERT INTO {fqn} VALUES ({placeholders})", rows)
    return len(rows)


# ---------- Databricks Jobs (Model Monitor) ----------
def run_job(job_id: int) -> int:
    """Trigger a job run and return the new run_id (does not block)."""
    w = get_workspace_client()
    waiter = w.jobs.run_now(job_id=job_id)
    return int(waiter.run_id)


def cancel_run(run_id: int) -> None:
    """Request cancellation of a job run."""
    w = get_workspace_client()
    w.jobs.cancel_run(run_id=run_id)


def get_run_status(run_id: int) -> dict:
    """Current state of a job run, normalized for the UI."""
    w = get_workspace_client()
    run = w.jobs.get_run(run_id=run_id)
    state = run.state
    life = (
        state.life_cycle_state.value
        if state and state.life_cycle_state
        else None
    )
    result = (
        state.result_state.value if state and state.result_state else None
    )
    return {
        "run_id": int(run_id),
        "life_cycle_state": life,  # PENDING / RUNNING / TERMINATING / TERMINATED ...
        "result_state": result,  # SUCCESS / FAILED / CANCELED / TIMEDOUT
        "state_message": state.state_message if state else None,
        "run_page_url": run.run_page_url,
    }


def list_active_run(job_id: int):
    """Return the most recent still-running run for a job, or None.

    Lets the UI recover a job that was started earlier: Databricks is the source
    of truth, so a page reload re-discovers a run that is still in progress
    instead of relying on lost client-side state.
    """
    w = get_workspace_client()
    for run in w.jobs.list_runs(job_id=job_id, active_only=True):
        return get_run_status(int(run.run_id))
    return None


# ---------- Dashboards (aggregated reads for the Dashboards page) ----------
def _run_df(sql: str) -> pd.DataFrame:
    """Execute a read-only SQL statement and return the result as a DataFrame."""
    conn = get_sql_connection()
    with conn.cursor() as cur:
        cur.execute(sql)
        return cur.fetchall_arrow().to_pandas()


def table_last_updated(catalog: str, schema: str, table: str):
    """Latest Delta-history entry for a table: {timestamp, operation} or None.

    Uses ``DESCRIBE HISTORY`` so the UI can show when the forecast table was
    last written. Returns None if the table has no Delta history (or the call
    is not permitted).
    """
    fqn = f"`{catalog}`.`{schema}`.`{table}`"
    try:
        df = _run_df(f"DESCRIBE HISTORY {fqn} LIMIT 1")
    except Exception:
        return None
    if df.empty:
        return None
    row = df.iloc[0]
    return {
        "timestamp": row.get("timestamp"),
        "operation": row.get("operation"),
    }


def demand_dashboard(
    catalog: str, schema: str, table: str, top_n: int = 15
) -> dict:
    """Server-side aggregations for the demand-forecasting dashboard.

    Everything is computed on the SQL warehouse (GROUP BY) so only small,
    chart-ready summaries cross the wire — never the full forecast table.
    """
    fqn = f"`{catalog}`.`{schema}`.`{table}`"
    qty = "predicted_sold_qty"

    kpi = _run_df(
        f"""
        SELECT
          COUNT(*)                          AS row_count,
          COUNT(DISTINCT group_article_id)  AS n_articles,
          COUNT(DISTINCT store_pos)         AS n_stores,
          COUNT(DISTINCT `date`)            AS n_days,
          SUM({qty})                        AS total_qty,
          MIN(`date`)                       AS min_date,
          MAX(`date`)                       AS max_date
        FROM {fqn}
        """
    )
    k = kpi.iloc[0].to_dict() if not kpi.empty else {}
    total_qty = k.get("total_qty")
    n_days = k.get("n_days") or 0
    avg_daily = (float(total_qty) / n_days) if (total_qty is not None and n_days) else None

    timeseries = _run_df(
        f"""
        SELECT `date` AS date, SUM({qty}) AS total_qty
        FROM {fqn}
        GROUP BY `date`
        ORDER BY `date`
        """
    )

    top_articles = _run_df(
        f"""
        SELECT group_article_id, SUM({qty}) AS total_qty
        FROM {fqn}
        GROUP BY group_article_id
        ORDER BY total_qty DESC
        LIMIT {int(top_n)}
        """
    )

    top_stores = _run_df(
        f"""
        SELECT store_pos, SUM({qty}) AS total_qty
        FROM {fqn}
        GROUP BY store_pos
        ORDER BY total_qty DESC
        LIMIT {int(top_n)}
        """
    )

    article_options = _run_df(
        f"""
        SELECT
          group_article_id,
          SUM({qty}) AS total_qty
        FROM {fqn}
        GROUP BY group_article_id
        ORDER BY total_qty DESC, group_article_id
        """
    )

    store_options = _run_df(
        f"""
        SELECT
          store_pos,
          SUM({qty}) AS total_qty
        FROM {fqn}
        GROUP BY store_pos
        ORDER BY total_qty DESC, store_pos
        """
    )

    return {
        "table": f"{catalog}.{schema}.{table}",
        "last_updated": table_last_updated(catalog, schema, table),
        "kpis": {
            "row_count": k.get("row_count"),
            "n_articles": k.get("n_articles"),
            "n_stores": k.get("n_stores"),
            "n_days": n_days,
            "total_qty": total_qty,
            "avg_daily": avg_daily,
            "min_date": k.get("min_date"),
            "max_date": k.get("max_date"),
        },
        "timeseries": timeseries.to_dict(orient="records"),
        "top_articles": top_articles.to_dict(orient="records"),
        "top_stores": top_stores.to_dict(orient="records"),
        "article_options": article_options.to_dict(orient="records"),
        "store_options": store_options.to_dict(orient="records"),
    }


def demand_store_articles(
    catalog: str, schema: str, table: str, store_pos: str
) -> list[dict]:
    """Article options scoped to a selected store."""
    store = str(store_pos).strip()
    if not store:
        return []
    fqn = f"`{catalog}`.`{schema}`.`{table}`"
    qty = "predicted_sold_qty"
    quoted_store = "'" + store.replace("'", "''") + "'"
    df = _run_df(
        f"""
        SELECT
          CAST(group_article_id AS STRING) AS group_article_id,
          SUM({qty}) AS total_qty
        FROM {fqn}
        WHERE CAST(store_pos AS STRING) = {quoted_store}
        GROUP BY CAST(group_article_id AS STRING)
        ORDER BY total_qty DESC, CAST(group_article_id AS STRING)
        """
    )
    return df.to_dict(orient="records")


def demand_article_series(
    catalog: str, schema: str, table: str, articles: list[str], store_pos: str | None = None
) -> list[dict]:
    """Daily demand curves for one or more selected articles."""
    article_list = [str(a).strip() for a in articles if str(a).strip()]
    if not article_list:
        return []
    quoted_items = ["'" + a.replace("'", "''") + "'" for a in article_list]
    quoted = ", ".join(quoted_items)
    fqn = f"`{catalog}`.`{schema}`.`{table}`"
    qty = "predicted_sold_qty"
    store_filter = ""
    if store_pos is not None and str(store_pos).strip():
        quoted_store = "'" + str(store_pos).strip().replace("'", "''") + "'"
        store_filter = f"AND CAST(store_pos AS STRING) = {quoted_store}"
    df = _run_df(
        f"""
        SELECT
          CAST(group_article_id AS STRING) AS group_article_id,
          `date` AS date,
          SUM({qty}) AS total_qty
        FROM {fqn}
        WHERE CAST(group_article_id AS STRING) IN ({quoted})
          {store_filter}
        GROUP BY CAST(group_article_id AS STRING), `date`
        ORDER BY CAST(group_article_id AS STRING), `date`
        """
    )
    return df.to_dict(orient="records")


# ---------- Unity Catalog Volume (Data Upload) ----------
# Files are stored in the managed volume workspace.default.data_upload, which is
# mounted in the filesystem under this path.
DATA_UPLOAD_VOLUME = "workspace.default.data_upload"
DATA_UPLOAD_PATH = "/Volumes/workspace/default/data_upload"


def list_volume_files() -> list[dict]:
    """List the files currently in the data_upload volume (non-recursive).

    Returns a list of {name, path, size, is_directory, last_modified} dicts.
    """
    w = get_workspace_client()
    entries = []
    for e in w.files.list_directory_contents(DATA_UPLOAD_PATH):
        entries.append(
            {
                "name": e.path.rsplit("/", 1)[-1] if e.path else None,
                "path": e.path,
                "size": e.file_size,
                "is_directory": bool(e.is_directory),
                "last_modified": e.last_modified,
            }
        )
    entries.sort(key=lambda x: (x["is_directory"], (x["name"] or "").lower()))
    return entries


def upload_to_volume(filename: str, content: bytes, overwrite: bool = True) -> dict:
    """Upload raw bytes to ``<data_upload volume>/<filename>``.

    The filename is sanitized to its basename so a client can't write outside
    the target volume via a crafted path.
    """
    safe_name = str(filename).replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not safe_name or safe_name in (".", ".."):
        raise ValueError("Invalid file name.")
    dest = f"{DATA_UPLOAD_PATH}/{safe_name}"
    w = get_workspace_client()
    w.files.upload(dest, io.BytesIO(content), overwrite=overwrite)
    return {"name": safe_name, "path": dest, "size": len(content)}


def delete_volume_file(filename: str) -> None:
    """Delete a single file from the data_upload volume by name."""
    safe_name = str(filename).replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not safe_name or safe_name in (".", ".."):
        raise ValueError("Invalid file name.")
    w = get_workspace_client()
    w.files.delete(f"{DATA_UPLOAD_PATH}/{safe_name}")


# ---------- PE / MDO pipeline volume and job helpers ----------

PE_MDO_UPLOAD_PATH = "/Volumes/workspace/default/pemdo_ui_uploads"
PE_JOB_ID = 987166968405277
MDO_JOB_ID = 754415129141382


def upload_to_pe_mdo_volume(session_id: str, filename: str, content: bytes) -> dict:
    """Upload a CSV/Excel file into the PE-MDO input volume under a session subdirectory.

    The session_id (a UUID) isolates each run so concurrent users don't collide.
    """
    safe_name = str(filename).replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not safe_name or safe_name in (".", ".."):
        raise ValueError("Invalid file name.")
    dest = f"{PE_MDO_UPLOAD_PATH}/{session_id}/{safe_name}"
    w = get_workspace_client()
    w.files.upload(dest, io.BytesIO(content), overwrite=True)
    return {"name": safe_name, "path": dest, "size": len(content), "session_id": session_id}


def run_pe_job(job_params: dict) -> int:
    """Trigger the PE end-to-end pipeline and return the run_id (does not block).

    All values in job_params are coerced to str as the Databricks Jobs API
    requires string-typed job parameters.
    """
    w = get_workspace_client()
    str_params = {k: str(v) for k, v in job_params.items()}
    result = w.jobs.run_now(job_id=PE_JOB_ID, job_parameters=str_params)
    return int(result.run_id)


def run_mdo_job(job_params: dict) -> int:
    """Trigger the MDO end-to-end pipeline and return the run_id (does not block)."""
    w = get_workspace_client()
    str_params = {k: str(v) for k, v in job_params.items()}
    result = w.jobs.run_now(job_id=MDO_JOB_ID, job_parameters=str_params)
    return int(result.run_id)


def get_run_status_with_tasks(run_id: int) -> dict:
    """Return job run status including per-task breakdown for the step progress UI."""
    w = get_workspace_client()
    run = w.jobs.get_run(run_id=run_id)
    state = run.state
    life = state.life_cycle_state.value if state and state.life_cycle_state else None
    result = state.result_state.value if state and state.result_state else None

    tasks = []
    for task in (run.tasks or []):
        t_state = task.state
        t_life = (
            t_state.life_cycle_state.value
            if t_state and t_state.life_cycle_state
            else None
        )
        t_result = (
            t_state.result_state.value
            if t_state and t_state.result_state
            else None
        )
        tasks.append(
            {
                "task_key": task.task_key,
                "life_cycle_state": t_life,
                "result_state": t_result,
                "state_message": t_state.state_message if t_state else None,
            }
        )

    return {
        "run_id": int(run_id),
        "life_cycle_state": life,
        "result_state": result,
        "state_message": state.state_message if state else None,
        "run_page_url": run.run_page_url,
        "tasks": tasks,
    }


def get_mdo_recommendations(
    output_schema: str,
    table_prefix: str,
    limit: int = 5000,
    offset: int = 0,
) -> dict:
    """Query the MDO final recommendation and quality summary tables.

    Returns a dict with ``recommendations`` (list of row dicts) and
    ``quality_summary`` (single dict or None).
    """
    rec_fqn = f"{output_schema}.{table_prefix}_mdo_phase1_final_recommendation"
    qs_fqn = f"{output_schema}.{table_prefix}_mdo_phase1_quality_summary"

    rec_df = _run_df(
        f"SELECT * FROM {rec_fqn} ORDER BY pe_article, pe_store_group, date"
        f" LIMIT {int(limit)} OFFSET {int(offset)}"
    )

    try:
        qs_df = _run_df(f"SELECT * FROM {qs_fqn} ORDER BY created_timestamp DESC LIMIT 1")
        quality_summary = qs_df.iloc[0].to_dict() if not qs_df.empty else None
    except Exception:
        quality_summary = None

    return {
        "recommendations": rec_df.to_dict(orient="records"),
        "quality_summary": quality_summary,
        "total_count": len(rec_df),
        "limit": limit,
        "offset": offset,
    }
