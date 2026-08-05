"""PE + MDO pipeline — trigger jobs, poll status, and serve results.

Two chained Databricks jobs:
  1. PE_End_To_End_Pipeline  (job 987166968405277) – price elasticity modelling
  2. MDO_End_To_End_Pipeline (job 754415129141382) – markdown discount optimisation

Workflow enforced by the UI:
  Step 1: upload CSV  → POST /api/mdo/upload
  Step 2: run PE      → POST /api/pe/run
          poll        → GET  /api/pe/status/{run_id}
  Step 3: run MDO     → POST /api/mdo/run   (needs pe_run_id from step 2)
          poll        → GET  /api/mdo/status/{run_id}
  Step 4: view output → GET  /api/mdo/recommendations
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel, Field

from .. import databricks_client as dbx
from ..serialize import clean

router = APIRouter(tags=["mdo"])


# ------------------------------------------------------------------ helpers --

def _guard(fn):
    try:
        return fn()
    except dbx.DatabricksNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"{type(e).__name__}: {e}")


# ------------------------------------------------------------------ models ---

class ColumnMapping(BaseModel):
    product_col: str = "group_article"
    store_col: str = "store"
    date_col: str = "invoice_date"
    week_col: str = "week_start_date"
    quantity_col: str = "quantity_sold"
    price_col: str = "unit_price"
    base_price_col: str = "base_price"
    discount_col: str = "discount"
    category_col: str = "category"
    product_type_col: str = "product_type"
    product_division_col: str = "product_division"
    country_col: str = "country"
    gender_col: str = "gender"
    stock_col: str = "stock_quantity"
    inventory_col: str = "inventory_quantity"


class PeRunRequest(BaseModel):
    input_path: str = Field(..., description="Volume CSV path or Delta table FQN")
    input_format: str = Field("csv", description="'csv' or 'delta'")
    output_schema: str = "workspace.default"
    table_prefix: str = Field(..., description="Unique prefix for all output tables")
    time_grain: str = Field("daily", description="'daily' or 'weekly'")
    allowed_scenario_discounts: list[float] = [0, 0.05, 0.075, 0.1, 0.15, 0.2]
    max_discount: float = 0.2
    run_base_data: bool = True
    column_mapping: ColumnMapping = Field(default_factory=ColumnMapping)


class MdoConfig(BaseModel):
    allowed_scenario_discounts: list[float] = [0, 0.05, 0.075, 0.1, 0.15, 0.2]
    max_discount: float = 0.2
    max_abs_elasticity: float = 11
    mdo_ready_threshold: float = 0.7
    mdo_objective: str = "revenue"
    min_history_days: int = 30
    min_price_variation: float = 0
    min_discount_variation: float = 0.01
    min_prediction_confidence: float = 0.6
    min_sales_uplift_pct: float = 0


class MdoRunRequest(BaseModel):
    pe_run_id: int = Field(..., description="Run ID returned by the PE job")
    output_schema: str = "workspace.default"
    table_prefix: str = Field(..., description="Same prefix used for the PE run")
    mdo_config: MdoConfig = Field(default_factory=MdoConfig)


# ------------------------------------------------------------------ routes ---

@router.post("/mdo/upload")
async def upload_pe_file(file: UploadFile = File(...)):
    """Upload a CSV (or Excel) file to the PE/MDO input volume.

    Returns the volume path and a session_id. Pass the volume path as
    ``input_path`` when calling ``/api/pe/run``.
    """
    content = await file.read()
    session_id = str(uuid.uuid4())
    result = _guard(
        lambda: dbx.upload_to_pe_mdo_volume(session_id, file.filename, content)
    )
    return {
        "session_id": result["session_id"],
        "file_name": result["name"],
        "volume_path": result["path"],
        "size": result["size"],
    }


@router.post("/pe/run")
def run_pe(req: PeRunRequest):
    """Trigger the PE end-to-end pipeline.  Returns ``{pe_run_id, table_prefix}``."""
    cm = req.column_mapping
    job_params = {
        "input_path": req.input_path,
        "input_format": req.input_format,
        "output_schema": req.output_schema,
        "table_prefix": req.table_prefix,
        "time_grain": req.time_grain,
        "allowed_scenario_discounts": ",".join(str(d) for d in req.allowed_scenario_discounts),
        "max_discount": req.max_discount,
        "run_base_data": "yes" if req.run_base_data else "no",
        # column mapping
        "product_col": cm.product_col,
        "store_col": cm.store_col,
        "date_col": cm.date_col,
        "week_col": cm.week_col,
        "quantity_col": cm.quantity_col,
        "price_col": cm.price_col,
        "base_price_col": cm.base_price_col,
        "discount_col": cm.discount_col,
        "category_col": cm.category_col,
        "product_type_col": cm.product_type_col,
        "product_division_col": cm.product_division_col,
        "country_col": cm.country_col,
        "gender_col": cm.gender_col,
        "stock_col": cm.stock_col,
        "inventory_col": cm.inventory_col,
    }
    run_id = _guard(lambda: dbx.run_pe_job(job_params))
    return {
        "pe_run_id": run_id,
        "output_schema": req.output_schema,
        "table_prefix": req.table_prefix,
    }


@router.get("/pe/status/{run_id}")
def pe_status(run_id: int):
    """Current state of a PE job run, including per-task breakdown."""
    return _guard(lambda: dbx.get_run_status_with_tasks(run_id))


@router.post("/mdo/run")
def run_mdo(req: MdoRunRequest):
    """Trigger the MDO pipeline after PE has succeeded. Returns ``{mdo_run_id}``."""
    cfg = req.mdo_config
    job_params = {
        "output_schema": req.output_schema,
        "table_prefix": req.table_prefix,
        "allowed_scenario_discounts": ",".join(str(d) for d in cfg.allowed_scenario_discounts),
        "max_discount": cfg.max_discount,
        "max_abs_elasticity": cfg.max_abs_elasticity,
        "mdo_ready_threshold": cfg.mdo_ready_threshold,
        "mdo_objective": cfg.mdo_objective,
        "min_history_days": cfg.min_history_days,
        "min_price_variation": cfg.min_price_variation,
        "min_discount_variation": cfg.min_discount_variation,
        "min_prediction_confidence": cfg.min_prediction_confidence,
        "min_sales_uplift_pct": cfg.min_sales_uplift_pct,
    }
    run_id = _guard(lambda: dbx.run_mdo_job(job_params))
    return {
        "mdo_run_id": run_id,
        "pe_run_id": req.pe_run_id,
        "output_schema": req.output_schema,
        "table_prefix": req.table_prefix,
    }


@router.get("/mdo/status/{run_id}")
def mdo_status(run_id: int):
    """Current state of an MDO job run, including per-task breakdown."""
    return _guard(lambda: dbx.get_run_status_with_tasks(run_id))


@router.get("/mdo/recommendations")
def mdo_recommendations(
    output_schema: str = "workspace.default",
    table_prefix: str = "beebi_ui_current",
    limit: int = 5000,
    offset: int = 0,
):
    """Fetch MDO final recommendations + quality summary for a completed run."""
    raw = _guard(
        lambda: dbx.get_mdo_recommendations(output_schema, table_prefix, limit, offset)
    )
    return clean(raw)
