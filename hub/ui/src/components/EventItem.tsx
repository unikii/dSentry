import { useState } from "react";
import { Check, ShieldAlert, ShieldCheck, Siren, TriangleAlert, Wifi, WifiOff, type LucideIcon } from "lucide-react";
import { actEvent, type EventResponse } from "@/client";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { unwrap } from "@/lib/api";
import { toastError } from "@/lib/toast";
import { eventTypeLabel, eventTypeMeta } from "@/lib/constants";
import { useLanguage } from "@/context/lang-context";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

interface EventItemProps {
  event: EventResponse;
  onAct?: (id: number) => void;
  onOpenNote?: (event: EventResponse) => void;
  showDevice?: boolean;
}

const NOTE_PREVIEW_LEN = 160;

const EVENT_ICONS: Record<string, LucideIcon> = {
  device_smart_fail: ShieldAlert,
  device_smart_success: ShieldCheck,
  device_threshold_warning: TriangleAlert,
  device_threshold_critical: Siren,
  device_missing: WifiOff,
  device_online: Wifi,
};

export function EventIcon({ type }: { type: string }) {
  const Icon = EVENT_ICONS[type] ?? TriangleAlert;
  return (
    <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg", eventTypeMeta(type).className)}>
      <Icon className="size-[18px]" />
    </span>
  );
}

export function EventItem({ event, onAct, onOpenNote, showDevice = true }: EventItemProps) {
  const { t } = useLanguage();
  const [acking, setAcking] = useState(false);
  const unread = !event.act_at;
  const note = event.note ?? "";
  const longNote = note.length > NOTE_PREVIEW_LEN;
  const handleClick = () => {
    if (unread && !acking) {
      setAcking(true);
      unwrap(actEvent({ path: { event_id: event.id } }))
        .then(() => onAct?.(event.id))
        .catch((e) => toastError(e, t("event.failedAct")))
        .finally(() => setAcking(false));
    }
  };

  return (
    <article className="panel flex items-start gap-3 p-4 sm:gap-4 sm:p-5">
      <EventIcon type={event.event_type} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
          <h2 className="font-semibold">{eventTypeLabel(event.event_type, t)}</h2>
          {unread && <span className="bg-info/10 text-info rounded-md px-1.5 py-0.5 text-xs font-medium">{t("events.new")}</span>}
          {showDevice && event.device_id && (
            <Link className="small-link max-w-full truncate" to={`/devices/${event.device_id}?tab=events`} state={{ from: "/events" }}>
              <span className="truncate">{event.device_name || `#${event.device_id}`}</span>
            </Link>
          )}
          <time className="text-muted-foreground text-xs sm:ml-auto" title={formatDateTime(event.add_at)}>{formatRelative(event.add_at)}</time>
        </div>
        {note && <p className="text-muted-foreground mt-2 text-[13px] leading-relaxed break-words whitespace-pre-wrap">
          {longNote ? note.slice(0, NOTE_PREVIEW_LEN) + "…" : note}
          {longNote && onOpenNote && <button className="small-link ml-1" onClick={() => onOpenNote(event)}>{t("event.viewFull")}</button>}
        </p>}
        <div className="text-muted-foreground mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {formatDateTime(event.add_at)}
          {event.alert_at && <span>{t("event.alerted", { when: formatRelative(event.alert_at) })}</span>}
          {event.act_at && <span>{t("event.read", { when: formatRelative(event.act_at) })}</span>}
          {unread && <Button onClick={handleClick} variant="ghost" size="sm" className="-ml-2 sm:ml-auto" disabled={acking}>
            <Check />{t("events.markOne")}
          </Button>}
        </div>
      </div>
    </article>
  );
}
