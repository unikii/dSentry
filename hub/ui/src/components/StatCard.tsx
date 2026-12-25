import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

const tones = {
  purple: "bg-nvme/10 text-nvme",
  green: "bg-success/10 text-success",
  orange: "bg-primary/10 text-primary",
  red: "bg-destructive/10 text-destructive",
  blue: "bg-info/10 text-info",
};

interface StatCardProps {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  tone: keyof typeof tones;
  to?: string;
}

export function StatCard({ icon: Icon, label, value, tone, to }: StatCardProps) {
  return (
    <div className={cn("panel @container min-w-0", to && "panel-hover")}>
      <div className="flex h-full items-center justify-between gap-1 p-3 @min-[196px]:gap-3 @min-[196px]:p-4 @min-[224px]:p-5">
        <div className="flex flex-col gap-1.5">
          <p className="text-muted-foreground text-[13px] font-medium">
            {to ? <Link className="after:absolute after:inset-0 after:rounded-xl" to={to}>{label}</Link> : label}
          </p>
          <p className="text-[24px] leading-tight font-semibold tracking-[-.04em] @min-[224px]:text-[30px]">{value}</p>
        </div>
        <span className={cn("absolute right-3 bottom-3.5 grid size-7 shrink-0 place-items-center rounded-lg @max-[158px]:hidden @min-[196px]:static @min-[196px]:size-9 @min-[224px]:size-11 @min-[224px]:rounded-xl pointer-events-none", tones[tone])}>
          <Icon className="size-4 @min-[196px]:size-5 @min-[224px]:size-[22px]" />
        </span>
      </div>
    </div>
  );
}
