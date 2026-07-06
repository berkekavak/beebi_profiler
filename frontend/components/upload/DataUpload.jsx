"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Button, Banner, Spinner, DataTable, Card } from "@/components/ui";

function formatSize(bytes) {
  if (bytes === null || bytes === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = Number(bytes);
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatDate(ms) {
  if (!ms) return "—";
  try {
    return new Date(Number(ms)).toLocaleString();
  } catch (_) {
    return "—";
  }
}

export default function DataUpload() {
  const [info, setInfo] = useState(null); // { volume, path, files }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState([]); // File[]
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef(null);

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const data = await api.uploadedFiles();
      setInfo(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  function addFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;
    setSelected((prev) => {
      const names = new Set(prev.map((f) => f.name + f.size));
      const merged = [...prev];
      incoming.forEach((f) => {
        if (!names.has(f.name + f.size)) merged.push(f);
      });
      return merged;
    });
    setMessage("");
  }

  function removeSelected(idx) {
    setSelected((prev) => prev.filter((_, i) => i !== idx));
  }

  async function doUpload() {
    if (selected.length === 0) return;
    setUploading(true);
    setError("");
    setMessage("");
    try {
      const res = await api.uploadFiles(selected);
      setMessage(`Uploaded ${res.uploaded.length} file(s) to the volume.`);
      setSelected([]);
      if (inputRef.current) inputRef.current.value = "";
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setUploading(false);
    }
  }

  async function doDelete(name) {
    if (!window.confirm(`Delete "${name}" from the volume?`)) return;
    setError("");
    setMessage("");
    try {
      await api.deleteUploadedFile(name);
      setMessage(`Deleted "${name}".`);
      await refresh();
    } catch (e) {
      setError(e.message);
    }
  }

  const files = (info?.files || []).filter((f) => !f.is_directory);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">Data Upload</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Upload files to the Unity Catalog volume{" "}
          <code className="rounded bg-sand px-1.5 py-0.5 text-xs text-ink">
            {info?.volume || "workspace.default.data_upload"}
          </code>{" "}
          and browse what's already there.
        </p>
      </div>

      {error && <Banner tone="error">{error}</Banner>}
      {message && <Banner tone="ok">{message}</Banner>}

      {/* Drop zone + picker */}
      <Card className="p-6">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            addFiles(e.dataTransfer.files);
          }}
          onClick={() => inputRef.current?.click()}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl2 border-2 border-dashed px-6 py-10 text-center transition ${
            dragOver
              ? "border-honey bg-honey-100/40"
              : "border-line hover:border-honey hover:bg-sand/40"
          }`}
        >
          <span className="text-3xl">⬆</span>
          <p className="mt-2 text-sm font-semibold text-ink">
            Drag &amp; drop files here, or click to browse
          </p>
          <p className="mt-1 text-xs text-ink-muted">
            Files are written to {info?.path || "/Volumes/workspace/default/data_upload"}
          </p>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => addFiles(e.target.files)}
          />
        </div>

        {selected.length > 0 && (
          <div className="mt-4 space-y-2">
            <p className="text-sm font-semibold text-ink">
              {selected.length} file(s) ready to upload
            </p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {selected.map((f, i) => (
                <li
                  key={f.name + f.size + i}
                  className="flex items-center justify-between gap-4 px-3 py-2 text-sm"
                >
                  <span className="truncate text-ink">{f.name}</span>
                  <span className="flex items-center gap-3">
                    <span className="tabular-nums text-ink-muted">
                      {formatSize(f.size)}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        removeSelected(i);
                      }}
                      className="text-ink-muted hover:text-red-600"
                      title="Remove"
                    >
                      ✕
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex items-center gap-3 pt-1">
              <Button onClick={doUpload} disabled={uploading}>
                {uploading ? "Uploading…" : `Upload ${selected.length} file(s)`}
              </Button>
              <Button
                variant="ghost"
                onClick={() => setSelected([])}
                disabled={uploading}
              >
                Clear
              </Button>
              {uploading && <Spinner label="Sending to Databricks…" />}
            </div>
          </div>
        )}
      </Card>

      {/* Existing files */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight text-ink">
            Files in volume
          </h2>
          <Button variant="ghost" onClick={refresh} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </Button>
        </div>

        {loading ? (
          <Spinner label="Loading files…" />
        ) : files.length === 0 ? (
          <p className="text-sm text-ink-muted">No files in the volume yet.</p>
        ) : (
          <DataTable
            rows={files}
            columns={["name", "size", "last_modified", ""]}
            render={{
              name: (v) => <span className="font-medium text-ink">{v}</span>,
              size: (v) => formatSize(v),
              last_modified: (v) => formatDate(v),
              "": (_, row) => (
                <button
                  onClick={() => doDelete(row.name)}
                  className="text-xs font-semibold text-red-600 hover:underline"
                >
                  Delete
                </button>
              ),
            }}
          />
        )}
      </div>
    </div>
  );
}
