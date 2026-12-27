import { getCurrentLocale, tStatic, type Locale } from "@/i18n";

function locale(): Locale {
  return getCurrentLocale();
}

type TimeKey =
  | "time.never"
  | "time.justNow"
  | "time.pastAffix"
  | "time.futureAffix"
  | "time.patternPast"
  | "time.patternFuture"
  | "time.unitMin"
  | "time.unitHour"
  | "time.unitDay"
  | "time.unitMonth"
  | "time.unitYear";

/** Default hub push interval in minutes (matches backend global_push_interval). */
export const DEFAULT_PUSH_INTERVAL_MIN = 30;
const OFFLINE_GRACE_MIN = 5;

/** Minutes without a metrics push before a node is considered offline. */
export function nodeOfflineMinutes(pushIntervalMinutes?: number | null): number {
  return (pushIntervalMinutes ?? DEFAULT_PUSH_INTERVAL_MIN) + OFFLINE_GRACE_MIN;
}

/** True when a node has never pushed or its last push is older than the offline threshold. */
export function isNodeOffline(
  lastMetricsPush?: string | null,
  pushIntervalMinutes?: number | null,
  now = Date.now(),
): boolean {
  const last = parseUTC(lastMetricsPush);
  if (!last) return true;
  return now - last.getTime() > nodeOfflineMinutes(pushIntervalMinutes) * 60_000;
}

/** SQLite datetimes are UTC ("YYYY-MM-DD HH:MM:SS"); parse them correctly. */
export function parseUTC(ts?: string | null): Date | null {
  if (!ts) return null;
  const normalized = ts.includes("T") ? ts : ts.replace(" ", "T");
  const withZone = /Z|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`;
  const d = new Date(withZone);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDateTime(ts?: string | null): string {
  const d = parseUTC(ts);
  if (!d) return "—";
  return d.toLocaleString(locale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDate(ts?: string | null): string {
  const d = parseUTC(ts);
  if (!d) return "—";
  return d.toLocaleDateString(locale(), { year: "numeric", month: "short", day: "numeric" });
}

export function formatRelative(ts?: string | null, now = Date.now()): string {
  const d = parseUTC(ts);
  if (!d) return tStatic("time.never");
  const diff = now - d.getTime();
  const abs = Math.abs(diff);
  const past = diff >= 0;
  const mins = Math.floor(abs / 60_000);
  if (mins < 1) return tStatic("time.justNow");

  let value: number;
  let unitKey: TimeKey;
  if (mins < 60) {
    value = mins;
    unitKey = "time.unitMin";
  } else {
    const hours = Math.floor(mins / 60);
    if (hours < 24) {
      value = hours;
      unitKey = "time.unitHour";
    } else {
      const days = Math.floor(hours / 24);
      if (days < 30) {
        value = days;
        unitKey = "time.unitDay";
      } else {
        const months = Math.floor(days / 30);
        if (months < 12) {
          value = months;
          unitKey = "time.unitMonth";
        } else {
          value = Math.floor(months / 12);
          unitKey = "time.unitYear";
        }
      }
    }
  }

  // Affix placement differs per language ("5m ago" vs "5分钟前" vs
  // "hace 5 min"), so each locale owns its assembly pattern.
  return tStatic(past ? "time.patternPast" : "time.patternFuture", {
    v: value,
    u: tStatic(unitKey, { count: value }),
    a: tStatic(past ? "time.pastAffix" : "time.futureAffix"),
  });
}

const BINARY_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"] as const;
const SI_UNITS = ["B", "KB", "MB", "GB", "TB", "PB", "EB"] as const;

function formatByteUnits(bytes: number | null | undefined, base: number, units: readonly string[], digits: number): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes === 0) return "0 B";
  const idx = Math.max(0, Math.min(Math.floor(Math.log(Math.abs(bytes)) / Math.log(base)), units.length - 1));
  const v = bytes / base ** idx;
  const fixed = Math.abs(v) >= 100 || idx === 0 || Number.isInteger(v) ? 0 : digits;
  return `${v.toFixed(fixed)} ${units[idx]}`;
}

export function formatBytes(bytes?: number | null, digits = 1): string {
  return formatByteUnits(bytes, 1024, BINARY_UNITS, digits);
}

export function formatSiBytes(bytes?: number | null, digits = 1): string {
  return formatByteUnits(bytes, 1000, SI_UNITS, digits);
}

export function formatSpeed(bytesPerSec?: number | null): string {
  if (bytesPerSec === null || bytesPerSec === undefined || !Number.isFinite(bytesPerSec)) return "—";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatNumber(n?: number | null): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n.toLocaleString(locale());
}
