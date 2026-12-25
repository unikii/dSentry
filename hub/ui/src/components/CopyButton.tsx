import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ButtonSize, ButtonVariant } from "@/components/ui/button-variants";
import { toastError } from "@/lib/toast";
import { useLanguage } from "@/context/lang-context";
import { cn } from "@/lib/utils";

interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
}

export function CopyButton({ text, label, copiedLabel, variant = "outline", size = "sm", className }: CopyButtonProps) {
  const { t } = useLanguage();
  const doneLabel = copiedLabel ?? t("common.copied");
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // clipboard API may be unavailable (non-secure context) — fallback
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      (document.querySelector('[role="dialog"]') ?? document.body).appendChild(ta);
      ta.select();
      let success = false;
      try {
        success = document.execCommand("copy");
      } catch {
        // The browser may also block the legacy clipboard API.
      }
      ta.remove();
      if (!success) {
        toastError(null, t("common.copyFailed"));
        return;
      }
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Button type="button" aria-label={copied ? doneLabel : label ?? t("common.copy")} variant={variant} size={size} onClick={copy} className={cn(copied && variant !== "default" && "text-success", className)}>
      {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      {label ? (copied ? doneLabel : label) : null}
    </Button>
  );
}
