import type { ExportReport } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";

export interface TransportExportProgressProps {
  readonly number: string;
  readonly done: number;
  readonly total: number;
  readonly report?: ExportReport | undefined;
}

function reportSummary(report: ExportReport): string {
  const parts = [
    report.processed < report.total ? `Проверено ${report.processed} из ${report.total}` : "",
    report.saved ? `Выгружено: ${report.saved}` : "",
    report.present ? `База уже есть: ${report.present}` : "",
    report.blocked ? `Конфликты с локальными файлами: ${report.blocked}` : "",
    report.failed ? `Ошибки: ${report.failed}` : "",
    report.unsupported ? `Неподдерживаемые объекты: ${report.unsupported}` : "",
    report.warnings ? `Предупреждения SAP: ${report.warnings}` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

export function TransportExportProgress({
  number,
  done,
  total,
  report,
}: TransportExportProgressProps) {
  if (report && total > 0 && done >= total) {
    const incomplete =
      report.processed < report.total ||
      report.blocked > 0 ||
      report.failed > 0 ||
      report.unsupported > 0 ||
      report.warnings > 0;
    const summary = reportSummary(report) || "Нет исходников для выгрузки";
    return incomplete ? (
      <SapAlert title={`Выгрузка ${number}`} tone="warning">
        <div className="flex flex-col gap-0.5">
          <span>{summary}</span>
          {report.notes.map((note) => (
            <span key={note}>{note}</span>
          ))}
        </div>
      </SapAlert>
    ) : (
      <p className="text-success-foreground text-xs">
        {number} · {summary}
      </p>
    );
  }
  if (total > 0 && done >= total) {
    return (
      <p className="text-success-foreground text-xs">
        {number} · Выгрузка завершена · объектов: {total}
      </p>
    );
  }
  const percent = total > 0 ? Math.min(100, Math.round((100 * done) / total)) : 0;
  const label =
    total > 0
      ? `Выгружаем ${number} · ${done} из ${total}`
      : `Читаем состав ${number} для выгрузки`;
  return (
    <div className="flex flex-col gap-1 rounded-[var(--control-radius)] border border-border/60 bg-card/40 p-2">
      <div className="flex items-center justify-between gap-2 text-muted-foreground text-xs">
        <span className="truncate font-mono">{label}</span>
        <span className="font-mono tabular-nums">{percent}%</span>
      </div>
      <div
        aria-label={label}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="sap-progress-track h-1.5 w-full overflow-hidden rounded-full bg-muted"
        role="progressbar"
      >
        <div
          className="sap-progress-fill h-full rounded-full bg-primary transition-[width] duration-150"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
