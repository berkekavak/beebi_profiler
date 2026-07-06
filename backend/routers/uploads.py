"""Data Upload — upload files to a Unity Catalog volume and list what's there.

Files land in the managed volume ``workspace.default.data_upload``. Add other
volumes by extending this router with a ``volume`` parameter if needed.
"""

from __future__ import annotations

from fastapi import APIRouter, File, HTTPException, UploadFile

from .. import databricks_client as dbx

router = APIRouter(tags=["uploads"])


def _guard(fn):
    try:
        return fn()
    except dbx.DatabricksNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # surface a readable message to the UI
        raise HTTPException(status_code=502, detail=f"{type(e).__name__}: {e}")


@router.get("/uploads/files")
def list_files():
    files = _guard(dbx.list_volume_files)
    return {"volume": dbx.DATA_UPLOAD_VOLUME, "path": dbx.DATA_UPLOAD_PATH, "files": files}


@router.post("/uploads")
async def upload(files: list[UploadFile] = File(...)):
    if not files:
        raise HTTPException(status_code=400, detail="No files provided.")
    uploaded = []
    for f in files:
        content = await f.read()
        result = _guard(lambda: dbx.upload_to_volume(f.filename, content))
        uploaded.append(result)
    return {"uploaded": uploaded}


@router.delete("/uploads/files/{name}")
def delete_file(name: str):
    _guard(lambda: dbx.delete_volume_file(name))
    return {"deleted": name}
