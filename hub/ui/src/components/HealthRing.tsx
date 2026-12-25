import { Link } from "react-router-dom";
import type { DeviceSummary } from "@/client";
import { useLanguage } from "@/context/lang-context";
import { healthCategories, healthColors } from "@/lib/fleet";

export function HealthRing({ summary }: { summary: DeviceSummary }) {
  const { t, lang } = useLanguage();
  const segments = healthCategories.filter(key => summary[key] > 0);
  const percent = (value: number) => summary.total ? value * 100 / summary.total : 0;
  const rate = new Intl.NumberFormat(lang, { style: "percent", maximumFractionDigits: 1 })
    .format(summary.total ? summary.healthy / summary.total : 0);
  return (
    <section className="panel @container flex min-w-0 flex-col p-5 sm:p-6">
      <h2 className="section-title">{t("overview.health")}</h2>
      <div className="mt-4 flex flex-1 flex-col items-center justify-evenly gap-4 @[300px]:flex-row @[360px]:gap-7">
        <div className="relative w-[min(170px,48%)] shrink-0">
          <svg viewBox="0 0 120 120" aria-hidden className="w-full -rotate-90 fill-none" strokeWidth="12">
            <circle cx="60" cy="60" r="53" stroke="var(--secondary)" />
            {segments.map((key, i) => {
              const size = percent(summary[key]);
              const offset = percent(segments.slice(0, i).reduce((n, k) => n + summary[k], 0));
              const gap = segments.length > 1 ? Math.min(0.9, size / 3) : 0;
              return <circle key={key} cx="60" cy="60" r="53" pathLength="100" stroke={healthColors[key]}
                strokeDasharray={`${size - gap} 100`} strokeDashoffset={-offset} />;
            })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <strong className="text-[27px] leading-tight font-semibold tracking-[-.04em] @[340px]:text-[32px]">
              {rate}
            </strong>
            <span className="text-muted-foreground text-xs">{t("health.healthy")}</span>
          </div>
        </div>
        <div className="grid w-full gap-0.5 @[300px]:max-w-[190px]">
          {healthCategories.map(key => (
            <Link to={`/devices?health=${key}`} key={key}
              className="text-muted-foreground hover:bg-secondary flex items-center gap-2.5 rounded-md px-1.5 py-2 text-[13px]">
              <span className="size-2.5 shrink-0 rounded-full" style={{background:healthColors[key]}} />
              {t(`health.${key}`)}<span className="text-foreground ml-auto font-semibold">{summary[key]}</span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
