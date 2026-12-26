import { cn } from "../core/ui/cn";
import { SapCard } from "../core/ui/SapCard";

export interface SapPrVersionDiffLine {
  readonly id?: string | undefined;
  readonly kind: "add" | "del" | "context";
  readonly text: string;
}

export interface SapPrVersionCompareCardProps {
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly systemLabel: string;
  readonly lines?: readonly SapPrVersionDiffLine[] | undefined;
  readonly provenance?: string | undefined;
  readonly unavailable?: boolean | undefined;
  readonly errorCode?: string | undefined;
  readonly className?: string | undefined;
}

const LINE_STYLE: Record<SapPrVersionDiffLine["kind"], { cls: string; prefix: string }> = {
  del: { cls: "bg-error/10 text-error-foreground dark:bg-error/18", prefix: "- " },
  add: { cls: "bg-success/10 text-success-foreground dark:bg-success/18", prefix: "+ " },
  context: { cls: "text-foreground", prefix: "  " },
};

export function SapPrVersionCompareCard({
  fromLabel,
  toLabel,
  systemLabel,
  lines = [],
  provenance,
  unavailable = false,
  errorCode,
  className,
}: SapPrVersionCompareCardProps) {
  const isUnavailable = unavailable || errorCode === "PR_ARCHIVE_VERSION_UNAVAILABLE";
  const seen = new Map<string, number>();

  return (
    <SapCard className={cn("flex min-w-0 flex-col gap-2.5", className)} padding="sm">
      <div
        className="flex min-w-0 flex-col gap-2.5"
        data-error-code={isUnavailable ? "PR_ARCHIVE_VERSION_UNAVAILABLE" : undefined}
        data-slot="sap-pr-version-compare-card"
      >
        <div className="flex min-w-0 items-baseline justify-between gap-2">
          <h3 className="min-w-0 truncate font-semibold text-sm text-foreground">
            Сравнение версий
          </h3>
          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">{`${fromLabel} → ${toLabel} (${systemLabel})`}</span>
        </div>

        {isUnavailable ? (
          <div
            className="rounded-sm border border-border/60 bg-muted/50 px-3 py-2.5 text-xs text-muted-foreground leading-relaxed"
            data-slot="sap-pr-version-unavailable"
          >
            Сохранённый снимок запрошенной версии недоступен. Подмена текущим исходником запрещена.
          </div>
        ) : (
          <>
            <div
              className="overflow-x-auto rounded-sm border border-border/60 font-mono text-xs"
              data-slot="sap-pr-version-diff"
            >
              {lines.length === 0 ? (
                <div className="px-3 py-2 text-muted-foreground">Нет различий между версиями.</div>
              ) : (
                lines.map((line) => {
                  const base = line.id ?? `${line.kind}:${line.text}`;
                  const n = seen.get(base) ?? 0;
                  seen.set(base, n + 1);
                  const st = LINE_STYLE[line.kind];
                  return (
                    <div
                      className={cn("whitespace-pre px-2.5 py-1", st.cls)}
                      data-diff-kind={line.kind}
                      key={n === 0 ? base : `${base}#${n}`}
                    >
                      {`${st.prefix}${line.text}`}
                    </div>
                  );
                })
              )}
            </div>
            {provenance && (
              <p className="text-2xs text-muted-foreground" data-slot="sap-pr-version-provenance">
                {provenance}
              </p>
            )}
          </>
        )}
      </div>
    </SapCard>
  );
}
