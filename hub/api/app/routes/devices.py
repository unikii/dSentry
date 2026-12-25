from typing import Literal

from fastapi import APIRouter, Depends, Query

from app.constants import MAX_KEYWORD_LENGTH
from app.dependencies import get_current_user, get_db
from app.metrics import MetricsQueryError
from app.models.common import APIResponse, NamedResp, PaginatedPayload, Resp
from app.models.event import EventResponse
from app.models.device import (
    DeviceMetricsPayload,
    DeviceResponse,
    DeviceSummary,
    TemperaturePoint,
    DeviceUpdateRequest,
    RawDetail,
    RawListItem,
)
from app.services.device import (
    delete_device,
    device_summary,
    get_device,
    get_device_events,
    get_device_raw,
    get_device_raws,
    list_devices,
    update_device,
)
from app.services.metrics_store import get_device_metrics, get_fleet_temperatures
from app.services.vendor_guess import guess_vendor
from app.utils import page_count, parse_json_array, parse_json_object, parse_ts

router = APIRouter(prefix="/devices", tags=["devices"])


def _device_to_response(d: dict) -> DeviceResponse:
    tags_val = parse_json_array(d.get("tags"))

    return DeviceResponse(
        id=d["id"],
        user_id=d["user_id"],
        device_hash=d["device_hash"],
        meta_hash=d["meta_hash"],
        device_name=d.get("device_name", ""),
        device_type=d["device_type"],
        using_protocol=d.get("using_protocol"),
        device_ext=parse_json_object(d.get("device_ext")),
        smart_available=bool(d.get("smart_available")) if d.get("smart_available") is not None else None,
        smart_enabled=bool(d.get("smart_enabled")) if d.get("smart_enabled") is not None else None,
        smart_status=d.get("smart_status"),
        threshold_status=d.get("threshold_status"),
        last_event_at=parse_ts(d.get("last_event_at")),
        tags=tags_val,
        serial_number=d["serial_number"],
        model_name=d["model_name"],
        vendor=d.get("vendor"),
        total_capacity_bytes=d["total_capacity_bytes"],
        firmware_version=d.get("firmware_version"),
        vendor_guess=guess_vendor(d),
        archived=bool(d.get("archived", 0)),
        reg_at=parse_ts(d.get("reg_at")) or "",
    )


@router.get("", response_model=NamedResp("DeviceList", PaginatedPayload[DeviceResponse]), operation_id="list_devices")
async def get_devices(
    plimit: int = Query(50, ge=1, le=200),
    pnum: int = Query(1, ge=1),
    node_id: int | None = Query(None),
    device_type: str | None = Query(None),
    archived: bool | None = Query(None),
    keyword: str | None = Query(None, max_length=MAX_KEYWORD_LENGTH, description="Search model, serial number, path or tags"),
    health: Literal["healthy", "warning", "critical", "unknown", "attention"] | None = Query(None),
    sort_by: str = Query("reg_at"),
    sort_order: str = Query("desc"),
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    devices, total = await list_devices(
        db, user_id, plimit, pnum, node_id,
        device_type=device_type, archived=archived, keyword=keyword,
        sort_by=sort_by, sort_order=sort_order, health=health,
    )
    pages = page_count(total, plimit)

    return APIResponse.ok(
        PaginatedPayload(
            items=[_device_to_response(d) for d in devices],
            total=total,
            page=pnum,
            limit=plimit,
            pages=pages,
        )
    )


@router.get("/summary", response_model=NamedResp("DeviceSummaryResp", DeviceSummary), operation_id="get_device_summary")
async def get_device_summary(user_id: int = Depends(get_current_user), db=Depends(get_db)):
    return APIResponse.ok(await device_summary(db, user_id))


@router.get(
    "/temperatures",
    response_model=NamedResp("TemperatureHistory", list[TemperaturePoint]),
    operation_id="get_fleet_temperatures",
)
async def fleet_temperatures(
    period: Literal["24h", "7d", "30d"] = Query("24h"),
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    try:
        return APIResponse.ok(await get_fleet_temperatures(db, user_id, period))
    except MetricsQueryError:
        return APIResponse.fail("Metrics backend unavailable", status=1)


@router.get("/{device_id}", response_model=NamedResp("Device", DeviceResponse), operation_id="get_device")
async def get_device_endpoint(
    device_id: int,
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    device = await get_device(db, device_id, user_id)
    if device is None:
        return APIResponse.fail("Device not found", status=100)

    return APIResponse.ok(_device_to_response(device))


@router.patch("/{device_id}", response_model=NamedResp("Device", DeviceResponse), operation_id="update_device")
async def patch_device(
    device_id: int,
    body: DeviceUpdateRequest,
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    # Only touch tags when the client supplied them so clear_last_event alone
    # never erases existing tags.
    device = await update_device(
        db,
        device_id,
        user_id,
        tags=body.tags,
        clear_last_event=bool(body.clear_last_event),
    )
    if device is None:
        return APIResponse.fail("Device not found", status=100)

    return APIResponse.ok(_device_to_response(device))


@router.delete("/{device_id}", response_model=Resp, operation_id="archive_device")
async def delete_device_endpoint(
    device_id: int,
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    deleted = await delete_device(db, device_id, user_id)
    if not deleted:
        return APIResponse.fail("Device not found", status=100)

    return APIResponse.ok()


@router.post("/{device_id}/unarchive", response_model=Resp, operation_id="unarchive_device")
async def unarchive_device(
    device_id: int,
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    cursor = await db.execute(
        "UPDATE device SET archived = 0 WHERE id = ? AND user_id = ? AND archived = 1 RETURNING id",
        (device_id, user_id),
    )
    row = await cursor.fetchone()
    await db.commit()
    if row is None:
        return APIResponse.fail("Device not found or not archived", status=100)
    return APIResponse.ok()


@router.get(
    "/{device_id}/metrics",
    response_model=NamedResp("DeviceMetrics", DeviceMetricsPayload),
    operation_id="get_device_metrics",
)
async def get_device_metrics_endpoint(
    device_id: int,
    period: str = Query("day"),
    start: str | None = Query(None),
    end: str | None = Query(None),
    metric: str | None = Query(None),
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    try:
        data = await get_device_metrics(db, device_id, user_id, period, start, end, metric)
    except MetricsQueryError:
        # Do not turn a metrics-backend failure into an empty chart; the UI
        # shows an error toast for a non-zero envelope status instead.
        return APIResponse.fail("Metrics backend unavailable", status=1)
    except ValueError as exc:
        return APIResponse.fail(str(exc), status=1)
    if data is None:
        return APIResponse.fail("Device not found", status=100)

    return APIResponse.ok(data)


@router.get("/{device_id}/raws", response_model=NamedResp("RawList", list[RawListItem]), operation_id="get_device_raws")
async def get_device_raws_endpoint(
    device_id: int,
    start: str | None = Query(None),
    end: str | None = Query(None),
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    raws = await get_device_raws(db, device_id, user_id, start, end)
    if raws is None:
        return APIResponse.fail("Device not found", status=100)

    return APIResponse.ok(raws)


@router.get("/{device_id}/raws/{raw_id}", response_model=NamedResp("RawDetailResp", RawDetail), operation_id="get_device_raw")
async def get_device_raw_endpoint(
    device_id: int,
    raw_id: int,
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    raw = await get_device_raw(db, raw_id, device_id, user_id)
    if raw is None:
        return APIResponse.fail("Raw entry not found", status=100)

    return APIResponse.ok(raw)


@router.get("/{device_id}/events", response_model=NamedResp("DeviceEventList", list[EventResponse]), operation_id="get_device_events")
async def get_device_events_endpoint(
    device_id: int,
    user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    events = await get_device_events(db, device_id, user_id)
    if events is None:
        return APIResponse.fail("Device not found", status=100)

    return APIResponse.ok(events)
