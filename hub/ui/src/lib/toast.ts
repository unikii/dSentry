import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import { tStatic } from "@/i18n";

/** Toast an API failure; `notify=true` failures stay on screen longer. */
export function toastError(e: unknown, fallback?: string) {
  fallback ??= tStatic("common.error");
  if (e instanceof ApiError) {
    toast.error(e.message || fallback, e.notify ? { duration: 10_000 } : undefined);
  } else if (e instanceof Error) {
    toast.error(e.message || fallback);
  } else {
    toast.error(fallback);
  }
}

export function toastOk(message: string) {
  toast.success(message);
}
