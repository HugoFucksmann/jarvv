/** Formato de tamaños, fechas y listados con tope de caracteres. */


const KB = 1024;

const MB = KB * 1024;

const GB = MB * 1024;

function formatDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

/** Tamaño legible para el modelo (`12 KB`, `12.4 KB`, `3.2 MB`). */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < KB) return `${Math.round(bytes)} B`;
  if (bytes < MB) return `${formatDecimal(bytes / KB)} KB`;
  if (bytes < GB) return `${formatDecimal(bytes / MB)} MB`;
  return `${formatDecimal(bytes / GB)} GB`;
}

/** Fecha y hora local compacta (`YYYY-MM-DD HH:MM`). */
export function formatLocalDateTime(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hours = String(d.getHours()).padStart(2, "0");
  const minutes = String(d.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

/** Recorta líneas al presupuesto `budget` reservando espacio para cabecera y marcador de omisión. */
export function fitLinesToBudget(
  header: string,
  lines: readonly string[],
  budget: number,
  reserveChars = 180,
): { readonly shown: readonly string[]; readonly truncated: boolean } {
  const maxBody = Math.max(budget - Math.max(header.length + 1, reserveChars), 200);
  const shown: string[] = [];
  let used = 0;

  for (const line of lines) {
    const cost = line.length + (shown.length > 0 ? 1 : 0);
    if (shown.length > 0 && used + cost > maxBody) break;
    shown.push(line);
    used += cost;
  }

  return { shown, truncated: shown.length < lines.length };
}
