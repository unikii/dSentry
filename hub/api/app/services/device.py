import asyncio
import base64
import json
import math
import re
from typing import Any

import brotli
from aiosqlite import Connection

from app.config import settings
from app.constants import (
    MAX_DEVICE_EVENTS_LIMIT,
    MAX_KEYWORD_TOKENS,
    SQLITE_INT64_MAX,
    SQLITE_INT64_MIN,
)
from app.database import resolve_schema_file
from app.metrics import _build_line_protocol
from app.utils import escape_like, paginate_offset, sort_direction, stringify_timestamps

# The decompressed view is capped to avoid decompression bombs.
MAX_DECOMPRESSED_SIZE = 5 * 1024 * 1024

_SCHEMA: dict | None = None
_METRIC_META_BY_NAME: dict[str, dict] | None = None


def _load_metrics_schema() -> dict:
    global _SCHEMA, _METRIC_META_BY_NAME
    if _SCHEMA is not None:
        return _SCHEMA
    schema_path = resolve_schema_file("metrics_schema.json")
    try:
        with schema_path.open() as f:
            _SCHEMA = json.load(f)
    except FileNotFoundError as exc:
        raise FileNotFoundError(
            f"metrics_schema.json not found at {schema_path}"
        ) from exc
    _METRIC_META_BY_NAME = {
        f["name"]: f
        for f in _SCHEMA["measurements"]["device_metric"]["fields"]
    }
    return _SCHEMA


def get_metric_fields() -> list[dict]:
    schema = _load_metrics_schema()
    return schema["measurements"]["device_metric"]["fields"]


def _metric_meta(name: str) -> dict | None:
    if _METRIC_META_BY_NAME is None:
        _load_metrics_schema()
    assert _METRIC_META_BY_NAME is not None
    return _METRIC_META_BY_NAME.get(name)


THRESHOLD_META_FIELD = "smart_threshold_status"

DEVICE_EXT_MAP = {
    "wwn": "wwn",
    "ssd_tbw_warranty": "ssd_tbw_warranty",
    "nvme_pci_vendor_id": "pci_vendor_id",
    "nvme_pci_vendor_subsystem_id": "pci_vendor_subsystem_id",
    "nvme_ieee_oui_identifier": "ieee_oui_identifier",
    "nvme_available_spare_threshold": "available_spare_threshold",
    "nvme_warn_comp_temp_threshold": "warn_comp_temp_threshold",
    "nvme_critical_comp_temp_threshold": "critical_comp_temp_threshold",
    "nvme_maximum_data_transfer_size": "maximum_data_transfer_size",
    "hdd_form_factor": "form_factor",
    "hdd_rotation_rate": "rotation_rate",
    "ata_min_temperature_celsius": "min_temperature_celsius",
    "ata_max_temperature_celsius": "max_temperature_celsius",
    "scsi_manufacturing_date": "manufacturing_date",
    "scsi_drive_trip_temperature": "drive_trip_temperature",
    "scsi_hdd_specified_cycle_count": "hdd_specified_cycle_count",
    "scsi_hdd_specified_load_unload_count": "hdd_specified_load_unload_count",
}


def _map_device_type(raw: str | None) -> str:
    if not isinstance(raw, str):
        return "nvme"
    raw = raw.lower()
    if raw in {"nvme", "ata_hdd", "ata_ssd", "scsi_hdd", "scsi_ssd"}:
        return raw
    if raw in {"scsi", "sas"}:
        return "scsi_hdd"
    return "nvme"


def _coerce_str(val: Any, max_len: int = 100) -> str | None:
    if isinstance(val, str) and len(val) <= max_len:
        return val
    return None


def _coerce_int(val: Any, *, allow_bool: bool = False) -> int | None:
    result: int | None = None
    if isinstance(val, bool):
        if allow_bool:
            result = int(val)
    elif isinstance(val, int):
        result = val
    elif isinstance(val, float) and math.isfinite(val) and val.is_integer():
        result = int(val)
    if result is not None and SQLITE_INT64_MIN <= result <= SQLITE_INT64_MAX:
        return result
    return None


def _coerce_ext_scalar(val: Any) -> str | int | float | bool | None:
    """Validate device_ext values from untrusted node payloads (scalars only)."""
    if isinstance(val, bool):
        return val
    if isinstance(val, int):
        return val if SQLITE_INT64_MIN <= val <= SQLITE_INT64_MAX else None
    if isinstance(val, float):
        return val if math.isfinite(val) else None
    if isinstance(val, str):
        return val if len(val) <= 200 else None
    return None


def meta_to_common(meta: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(meta, dict):
        meta = {}
    result: dict[str, Any] = {
        "serial_number": _coerce_str(meta.get("serial_number")) or "",
        "model_name": _coerce_str(meta.get("model_name")) or "",
        "vendor": _coerce_str(meta.get("vendor")),
        "total_capacity_bytes": _coerce_int(meta.get("total_capacity_bytes")) or 0,
        "firmware_version": _coerce_str(meta.get("firmware_version")),
        "smart_status": _coerce_int(meta.get("smart_status")),
        "smart_enabled": _coerce_int(meta.get("smart_enabled"), allow_bool=True),
        "smart_available": _coerce_int(meta.get("smart_available"), allow_bool=True),
        "device_name": _coerce_str(meta.get("device_name")),
    }
    result["device_type"] = _map_device_type(
        _coerce_str(meta.get("device_type")) or _coerce_str(meta.get("protocol"))
    )
    result["using_protocol"] = (
        _coerce_str(meta.get("using_protocol")) or _coerce_str(meta.get("protocol"))
    )
    result["threshold_status"] = _coerce_int(meta.get(THRESHOLD_META_FIELD)) or 0
    return result


def meta_to_device_ext(meta: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(meta, dict):
        return None
    ext: dict[str, Any] = {}
    for go_field, ext_key in DEVICE_EXT_MAP.items():
        val = _coerce_ext_scalar(meta.get(go_field))
        if val is not None:
            ext[ext_key] = val
    return ext if ext else None


async def register_devices(
    db: Connection,
    user_id: int,
    devices: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[str]]:
    """Register/update devices inside the caller's transaction.

    Devices belong to the user, not to the node that first reported them:
    moving a disk to another machine reuses the same row and keeps its
    history. Returns per-device results plus line-protocol samples for the
    initial metrics; the caller sends them to VictoriaMetrics after committing.
    """
    device_hashes = list(
        dict.fromkeys(d.get("device_hash", "") for d in devices if d.get("device_hash"))
    )
    existing_map: dict[str, dict[str, Any]] = {}
    if device_hashes:
        placeholders = ", ".join("?" for _ in device_hashes)
        cursor = await db.execute(
            f"SELECT id, device_hash, meta_hash, archived FROM device "
            f"WHERE device_hash IN ({placeholders}) AND user_id = ?",
            (*device_hashes, user_id),
        )
        rows = await cursor.fetchall()
        existing_map = {r["device_hash"]: dict(r) for r in rows}

    results = []
    metric_lines: list[str] = []
    seen_hashes: set[str] = set()

    for dev in devices:
        device_hash = dev.get("device_hash", "")
        meta_hash = dev.get("meta_hash", "")
        if not device_hash or device_hash in seen_hashes:
            continue
        seen_hashes.add(device_hash)

        meta = dev.get("device_meta")
        if not isinstance(meta, dict):
            meta = {}
        initial_metrics = dev.get("initial_metrics")

        existing = existing_map.get(device_hash)
        is_archived = bool(existing["archived"]) if existing else False

        if existing:
            # Preserve the user's archive flag even on re-registration; refresh
            # metadata so unarchiving later shows current drive info.
            device_id = existing["id"]
            if existing["meta_hash"] != meta_hash:
                if meta:
                    await _update_device_meta(db, device_id, meta, meta_hash)
                else:
                    await db.execute(
                        "UPDATE device SET meta_hash = ? WHERE id = ?",
                        (meta_hash, device_id),
                    )
        else:
            device_id = await _insert_device(
                db, user_id, device_hash, meta_hash, meta
            )

        results.append({
            "device_hash": device_hash,
            "device_id": device_id,
        })

        if not is_archived and initial_metrics and isinstance(initial_metrics, dict):
            line = _metrics_to_line_protocol(device_id, initial_metrics)
            if line:
                metric_lines.append(line)

    return results, metric_lines


async def _insert_device(
    db: Connection,
    user_id: int,
    device_hash: str,
    meta_hash: str,
    meta: dict[str, Any],
) -> int:
    common = meta_to_common(meta)
    ext = meta_to_device_ext(meta)
    ext_json = json.dumps(ext) if ext else None

    cursor = await db.execute(
        "INSERT INTO device (user_id, device_type, using_protocol, device_ext, "
        "device_hash, meta_hash, device_name, serial_number, model_name, vendor, "
        "total_capacity_bytes, firmware_version, smart_status, smart_enabled, smart_available, "
        "threshold_status) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
        (
            user_id,
            common.get("device_type"),
            common.get("using_protocol"),
            ext_json,
            device_hash, meta_hash,
            common.get("device_name", ""),
            common.get("serial_number"),
            common.get("model_name"),
            common.get("vendor"),
            common.get("total_capacity_bytes"),
            common.get("firmware_version"),
            common.get("smart_status"),
            common.get("smart_enabled"),
            common.get("smart_available"),
            common.get("threshold_status", 0),
        ),
    )
    row = await cursor.fetchone()
    return row["id"]


async def _update_device_meta(
    db: Connection,
    device_id: int,
    meta: dict[str, Any],
    meta_hash: str,
) -> None:
    common = meta_to_common(meta)
    ext = meta_to_device_ext(meta)
    ext_json = json.dumps(ext) if ext else None

    await db.execute(
        "UPDATE device SET meta_hash = ?, "
        "device_type = ?, using_protocol = ?, device_ext = ?, "
        "device_name = ?, "
        "serial_number = ?, model_name = ?, vendor = ?, "
        "total_capacity_bytes = ?, firmware_version = ?, "
        "smart_status = ?, smart_enabled = ?, smart_available = ?, "
        "threshold_status = ? "
        "WHERE id = ?",
        (
            meta_hash,
            common.get("device_type"),
            common.get("using_protocol"),
            ext_json,
            common.get("device_name", ""),
            common.get("serial_number"),
            common.get("model_name"),
            common.get("vendor"),
            common.get("total_capacity_bytes"),
            common.get("firmware_version"),
            common.get("smart_status"),
            common.get("smart_enabled"),
            common.get("smart_available"),
            common.get("threshold_status", 0),
            device_id,
        ),
    )


# The summary, health filters and priority sort must agree even when a
# drive passes SMART but trips an attribute threshold.
_HEALTH = """CASE
    WHEN d.smart_status = 1 OR d.threshold_status = 2 THEN 'critical'
    WHEN d.threshold_status = 1 THEN 'warning'
    WHEN d.smart_status = 0 AND d.smart_enabled THEN 'healthy'
    ELSE 'unknown' END"""


async def device_summary(db: Connection, user_id: int) -> dict[str, int]:
    cursor = await db.execute(
        f"""SELECT {_HEALTH} AS health, COUNT(*) AS n, COALESCE(SUM(d.total_capacity_bytes), 0) AS capacity
            FROM device d WHERE d.user_id = ? AND d.archived = 0 GROUP BY health""",
        (user_id,),
    )
    summary = dict(total=0, capacity_bytes=0, healthy=0, warning=0, critical=0, unknown=0)
    for row in await cursor.fetchall():
        summary[row["health"]] = row["n"]
        summary["total"] += row["n"]
        summary["capacity_bytes"] += int(row["capacity"])
    return summary


async def list_devices(
    db: Connection,
    user_id: int,
    plimit: int = 50,
    pnum: int = 1,
    node_id: int | None = None,
    device_type: str | None = None,
    archived: bool | None = None,
    keyword: str | None = None,
    sort_by: str = "reg_at",
    sort_order: str = "desc",
    health: str | None = None,
) -> tuple[list[dict], int]:
    offset = paginate_offset(pnum, plimit)
    conditions = ["d.user_id = ?"]
    params: list[Any] = [user_id]

    if archived is None:
        conditions.append("d.archived = 0")
    else:
        conditions.append("d.archived = ?")
        params.append(1 if archived else 0)

    if node_id is not None:
        # Devices are user-scoped, but the nodes page still needs a "devices
        # last pushed by this node" view. That association is soft: it comes
        # from node.last_device_push, never from a hard device->node link.
        cursor = await db.execute(
            "SELECT last_device_push FROM node WHERE id = ? AND user_id = ?",
            (node_id, user_id),
        )
        node_row = await cursor.fetchone()
        device_ids: list[int] = []
        if node_row and node_row[0]:
            try:
                parsed_ids = json.loads(node_row[0])
                if isinstance(parsed_ids, list):
                    device_ids = [int(i) for i in parsed_ids if isinstance(i, int)]
            except (json.JSONDecodeError, TypeError, ValueError):
                device_ids = []

        if device_ids:
            placeholders = ", ".join("?" for _ in device_ids)
            conditions.append(f"d.id IN ({placeholders})")
            params.extend(device_ids)
        else:
            # An unknown node or a node that has not pushed devices yet must
            # return no devices, not every device owned by the user.
            conditions.append("1 = 0")

    if health == "attention":
        conditions.append(f"({_HEALTH}) IN ('critical', 'warning')")
    elif health:
        conditions.append(f"({_HEALTH}) = ?")
        params.append(health)

    if device_type:
        conditions.append("d.device_type = ?")
        params.append(device_type)

    if keyword:
        # Keyword covers model name, serial number, path and tags (JSON array of UTF-8 strings).
        # Cap token count to prevent SQLite query-complexity abuse.
        tokens = [
            t for t in re.split(r"[\s,，、]+", keyword.strip()) if t
        ][:MAX_KEYWORD_TOKENS]
        for tok in tokens:
            kw = f"%{escape_like(tok)}%"
            conditions.append(
                "(d.model_name LIKE ? ESCAPE '\\' OR d.serial_number LIKE ? ESCAPE '\\' "
                "OR d.device_name LIKE ? ESCAPE '\\' OR EXISTS ("
                "SELECT 1 FROM json_each(CASE WHEN json_valid(d.tags) THEN d.tags ELSE '[]' END) "
                "WHERE value LIKE ? ESCAPE '\\'))"
            )
            params.extend([kw, kw, kw, kw])

    where = " AND ".join(conditions)

    sort_column = _ALLOWED_SORT_COLUMNS.get(sort_by, "d.reg_at")
    direction = sort_direction(sort_order)

    cursor = await db.execute(f"SELECT COUNT(*) FROM device d WHERE {where}", params)
    row = await cursor.fetchone()
    total = row[0] if row else 0

    query = f'''
        SELECT d.* FROM device d
        WHERE {where}
        ORDER BY {sort_column} {direction}, d.id DESC
        LIMIT ? OFFSET ?
    '''
    params.extend([plimit, offset])

    cursor = await db.execute(query, params)
    rows = await cursor.fetchall()
    return [dict(r) for r in rows], total


async def get_device(db: Connection, device_id: int, user_id: int) -> dict | None:
    cursor = await db.execute(
        "SELECT * FROM device WHERE id = ? AND user_id = ?",
        (device_id, user_id),
    )
    row = await cursor.fetchone()
    return dict(row) if row else None


async def device_owned(db: Connection, device_id: int, user_id: int) -> bool:
    cursor = await db.execute(
        "SELECT id FROM device WHERE id = ? AND user_id = ? AND archived = 0",
        (device_id, user_id),
    )
    return await cursor.fetchone() is not None


async def update_device(
    db: Connection,
    device_id: int,
    user_id: int,
    *,
    tags: list[str] | None = None,
    clear_last_event: bool = False,
) -> dict | None:
    """Update device tags and/or clear last_event_at in a single query."""
    sets: list[str] = []
    args: list[Any] = []
    if tags is not None:
        sets.append("tags = ?")
        args.append(json.dumps(tags, ensure_ascii=False))
    if clear_last_event:
        sets.append("last_event_at = NULL")
    if not sets:
        return await get_device(db, device_id, user_id)

    args.extend([device_id, user_id])
    cursor = await db.execute(
        f"UPDATE device SET {', '.join(sets)} WHERE id = ? AND user_id = ? RETURNING *",
        args,
    )
    row = await cursor.fetchone()
    await db.commit()
    return dict(row) if row else None


async def delete_device(db: Connection, device_id: int, user_id: int) -> bool:
    cursor = await db.execute(
        "UPDATE device SET archived = 1 WHERE id = ? AND user_id = ? RETURNING id",
        (device_id, user_id),
    )
    row = await cursor.fetchone()
    await db.commit()
    return row is not None


# ---------------------------------------------------------------------------
# VictoriaMetrics-backed metrics
# ---------------------------------------------------------------------------


def _metrics_to_line_protocol(
    device_id: int,
    metrics: dict[str, Any],
    ts_s: int | None = None,
) -> str:
    fields: dict[str, object] = {}
    for f in get_metric_fields():
        val = metrics.get(f["go_field"])
        # Every schema field is numeric (not bool); drop anything else so a
        # malformed (or malicious) node value cannot poison the batch write.
        if not isinstance(val, bool) and isinstance(val, (int, float)):
            fields[f["name"]] = val

    return _build_line_protocol(
        measurement="device_metric",
        tags={"device_id": str(device_id)},
        fields=fields,
        ts_s=ts_s,
    )


async def push_metas(
    db: Connection,
    user_id: int,
    metas: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    hashes = list(dict.fromkeys(m.get("device_hash", "") for m in metas if m.get("device_hash")))
    if not hashes:
        return [{"device_hash": m.get("device_hash", ""), "updated": False} for m in metas]

    placeholders = ", ".join("?" for _ in hashes)
    cursor = await db.execute(
        f"SELECT id, device_hash, meta_hash FROM device "
        f"WHERE device_hash IN ({placeholders}) AND user_id = ? AND archived = 0",
        (*hashes, user_id),
    )
    rows = await cursor.fetchall()
    hash_to_device = {r["device_hash"]: {"id": r["id"], "meta_hash": r["meta_hash"]} for r in rows}

    results = []
    for m in metas:
        device_hash = m.get("device_hash", "")
        meta_hash = m.get("meta_hash", "")
        meta = m.get("device_meta")

        if not device_hash:
            results.append({"device_hash": "", "updated": False})
            continue

        dev = hash_to_device.get(device_hash)
        if dev is None:
            results.append({"device_hash": device_hash, "updated": False})
            continue

        if dev["meta_hash"] == meta_hash:
            results.append({"device_hash": device_hash, "updated": False})
            continue

        if meta:
            await _update_device_meta(db, dev["id"], meta, meta_hash)
        else:
            await db.execute(
                "UPDATE device SET meta_hash = ? WHERE id = ?",
                (meta_hash, dev["id"]),
            )
        dev["meta_hash"] = meta_hash

        results.append({"device_hash": device_hash, "updated": True})

    return results


async def any_device_hash_known(
    db: Connection, user_id: int, hashes: list[str]
) -> bool:
    """Whether any of the hashes belongs to this user (archived included)."""
    unique = list(dict.fromkeys(h for h in hashes if h))
    if not unique:
        return False
    placeholders = ", ".join("?" for _ in unique)
    cursor = await db.execute(
        f"SELECT 1 FROM device WHERE device_hash IN ({placeholders}) "
        f"AND user_id = ? LIMIT 1",
        (*unique, user_id),
    )
    return await cursor.fetchone() is not None


async def insert_device_raw(
    db: Connection,
    device_id: int,
    raw_data: bytes,
    collected_at: str | None = None,
) -> None:
    if collected_at:
        await db.execute(
            "INSERT INTO device_raw (device_id, raw_output, add_at) VALUES (?, ?, ?)",
            (device_id, raw_data, collected_at),
        )
    else:
        await db.execute(
            "INSERT INTO device_raw (device_id, raw_output) VALUES (?, ?)",
            (device_id, raw_data),
        )

    cap = settings.max_raw_per_device
    if cap > 0:
        await db.execute(
            "DELETE FROM device_raw WHERE device_id = ? AND id NOT IN ("
            "SELECT id FROM device_raw WHERE device_id = ? "
            "ORDER BY datetime(add_at) DESC, id DESC LIMIT ?)",
            (device_id, device_id, cap),
        )


async def push_raws(
    db: Connection,
    user_id: int,
    raws: dict[int, bytes],
    timestamps: dict[int, str] | None = None,
) -> int:
    device_ids = list(raws.keys())
    if not device_ids:
        return 0

    placeholders = ", ".join("?" for _ in device_ids)
    cursor = await db.execute(
        f"SELECT id FROM device WHERE id IN ({placeholders}) AND user_id = ? "
        f"AND archived = 0",
        (*device_ids, user_id),
    )
    rows = await cursor.fetchall()
    valid_ids = {r["id"] for r in rows}

    inserted = 0
    for device_id, raw_data in raws.items():
        if device_id not in valid_ids:
            continue
        await insert_device_raw(db, device_id, raw_data, (timestamps or {}).get(device_id))
        inserted += 1
    return inserted


_ALLOWED_SORT_COLUMNS = {
    "reg_at": "d.reg_at",
    "capacity": "d.total_capacity_bytes",
    "health": f"CASE ({_HEALTH}) WHEN 'critical' THEN 3 WHEN 'warning' THEN 2 WHEN 'unknown' THEN 1 ELSE 0 END",
}


def _decompress_bounded(raw: bytes, limit: int) -> bytes | None:
    """Decompress brotli data in-process with a strict output byte budget.

    Uses brotli's native `output_buffer_limit` so a decompression bomb can
    never allocate more than `limit` bytes, without spawning a Python
    subprocess per request. Returns `None` when the output exceeds `limit`;
    raises `brotli.error` on corrupt/non-brotli input.
    """
    if not raw:
        return b""

    decoder = brotli.Decompressor()
    out = bytearray()
    chunk_size = 4096
    for offset in range(0, len(raw), chunk_size):
        chunk = raw[offset:offset + chunk_size]
        budget = limit - len(out) + 1
        piece = decoder.process(chunk, output_buffer_limit=min(65536, budget))
        out.extend(piece)
        if len(out) > limit:
            return None
        while not decoder.can_accept_more_data():
            budget = limit - len(out) + 1
            if budget <= 0:
                return None
            piece = decoder.process(b"", output_buffer_limit=min(65536, budget))
            out.extend(piece)
            if len(out) > limit:
                return None
            if not piece:
                break
    while not decoder.is_finished():
        budget = limit - len(out) + 1
        if budget <= 0:
            return None
        piece = decoder.process(b"", output_buffer_limit=min(65536, budget))
        if not piece:
            raise brotli.error("Truncated brotli stream")
        out.extend(piece)
        if len(out) > limit:
            return None
    return bytes(out)


def _format_raw_row(row: dict) -> dict:
    d = dict(row)
    raw = d.get("raw_output")
    if raw is not None:
        try:
            decompressed = _decompress_bounded(raw, MAX_DECOMPRESSED_SIZE)
            if decompressed is None:
                d["raw_output"] = "[Raw output exceeds size limit]"
            else:
                d["raw_output"] = decompressed.decode("utf-8")
        except Exception:
            d["raw_output"] = base64.b64encode(raw).decode()
    return stringify_timestamps(d, "add_at")


async def get_device_raws(
    db: Connection,
    device_id: int,
    user_id: int,
    start: str | None = None,
    end: str | None = None,
) -> list[dict] | None:
    device = await get_device(db, device_id, user_id)
    if device is None:
        return None

    conditions = ["device_id = ?"]
    params: list[Any] = [device_id]
    if start:
        # The UI sends date-only values; include the whole end day rather than
        # silently dropping everything after midnight. datetime() parses both
        # storage formats (SQLite defaults use a space, node-supplied values
        # arrive as ISO-8601 with a T and offset).
        conditions.append("datetime(add_at) >= datetime(?)")
        params.append(f"{start} 00:00:00" if len(start) == 10 else start)
    if end:
        conditions.append("datetime(add_at) <= datetime(?)")
        params.append(f"{end} 23:59:59" if len(end) == 10 else end)

    cursor = await db.execute(
        "SELECT id, device_id, add_at "
        f"FROM device_raw WHERE {' AND '.join(conditions)} "
        "ORDER BY datetime(add_at) DESC, id DESC LIMIT 50",
        params,
    )

    rows = await cursor.fetchall()
    return [stringify_timestamps(dict(r), "add_at") for r in rows]


async def get_device_raw(
    db: Connection,
    raw_id: int,
    device_id: int,
    user_id: int,
) -> dict | None:
    device = await get_device(db, device_id, user_id)
    if device is None:
        return None

    cursor = await db.execute(
        "SELECT id, device_id, raw_output, add_at "
        "FROM device_raw WHERE id = ? AND device_id = ?",
        (raw_id, device_id),
    )
    row = await cursor.fetchone()
    if row is None:
        return None

    return await asyncio.to_thread(_format_raw_row, dict(row))


async def get_device_events(
    db: Connection,
    device_id: int,
    user_id: int,
) -> list[dict] | None:
    device = await get_device(db, device_id, user_id)
    if device is None:
        return None

    cursor = await db.execute(
        "SELECT e.*, d.model_name AS device_name "
        "FROM events e "
        "LEFT JOIN device d ON e.device_id = d.id "
        "WHERE e.device_id = ? AND e.user_id = ? "
        "ORDER BY datetime(e.add_at) DESC, e.id DESC LIMIT ?",
        (device_id, user_id, MAX_DEVICE_EVENTS_LIMIT),
    )

    rows = await cursor.fetchall()
    return [dict(r) for r in rows]
