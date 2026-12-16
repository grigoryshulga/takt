import type { ExportReport } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";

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
      <SapAlert size="compact" title={`Выгрузка ${number}`} tone="warning">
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
    <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/40 px-2.5 py-2">
      <SapPhasedProgressBar
        completedSteps={done}
        label={label}
        pct={percent}
        phase="executing"
        state="running"
        totalSteps={total}
        variant="card"
      />
    </div>
  );
}
