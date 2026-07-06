"""Dashboards — aggregated views built from Model Monitor output tables.

Currently serves the Demand Forecasting dashboard (all articles), reading the
latest data straight from Unity Catalog. Add new dashboards by extending
``DASHBOARDS`` with another table + settings.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from .. import databricks_client as dbx
from ..serialize import clean

router = APIRouter(tags=["dashboards"])


DASHBOARDS: dict[str, dict] = {
    "demand_forecasting": {
        "table": "workspace.demand_pred_outputs.demand_outputs_postprocessed",
        "top_n": 15,
    },
}


def _guard(fn):
    try:
        return fn()
    except dbx.DatabricksNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:  # surface a readable message to the UI
        raise HTTPException(status_code=502, detail=f"{type(e).__name__}: {e}")


@router.get("/dashboards/demand")
def demand():
    cfg = DASHBOARDS["demand_forecasting"]
    catalog, schema, table = cfg["table"].split(".")
    data = _guard(
        lambda: dbx.demand_dashboard(catalog, schema, table, cfg["top_n"])
    )
    return clean(data)


@router.get("/dashboards/demand/store-articles")
def demand_store_articles(store_pos: str):
    cfg = DASHBOARDS["demand_forecasting"]
    catalog, schema, table = cfg["table"].split(".")
    data = _guard(
        lambda: dbx.demand_store_articles(catalog, schema, table, store_pos)
    )
    return clean({"store_pos": store_pos, "articles": data})


@router.get("/dashboards/demand/series")
def demand_series(articles: str = "", store_pos: str = ""):
    cfg = DASHBOARDS["demand_forecasting"]
    catalog, schema, table = cfg["table"].split(".")
    selected = [a.strip() for a in articles.split(",") if a.strip()]
    data = _guard(
        lambda: dbx.demand_article_series(
            catalog,
            schema,
            table,
            selected,
            store_pos.strip() or None,
        )
    )
    return clean({"articles": selected, "store_pos": store_pos, "series": data})
