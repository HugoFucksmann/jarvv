/**
 * eval-decision/label.ts — UI local para etiquetar casos: muestra el estado que vio el modelo, las opciones, lo que decidió prod y lo que propone la traza; un clic
 * guarda la etiqueta en `data/labels/<punto>.jsonl`. Escucha solo en 127.0.0.1.
 *
 * Teclas: 1..9 eligen la opción, `p` confirma la propuesta, `a` marca ambiguo, `s` salta, `←`/`→` navegan.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { POINTS, prodOutcome } from "./points.ts";
import { loadCases, loadLabels, saveLabel } from "./store.ts";
import type { Case, Label, PointId } from "./types.ts";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const STYLE = `body{font:14px system-ui,sans-serif;margin:0;background:#f6f6f4;color:#1d1d1b}
main{max-width:1100px;margin:0 auto;padding:16px 20px}a{color:#2456a6}
pre{white-space:pre-wrap;background:#fff;border:1px solid #ddd;padding:12px;border-radius:6px;max-height:55vh;overflow:auto;font:12.5px ui-monospace,Consolas,monospace}
.row{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}button{font:inherit;padding:8px 12px;border:1px solid #bbb;border-radius:6px;background:#fff;cursor:pointer}
button.cur{border-color:#2456a6;background:#e7eefb}button.prop{border-color:#2a7a3b}.muted{color:#666}.small{font-size:12px}
table{border-collapse:collapse}td,th{padding:4px 10px;border-bottom:1px solid #e3e3e3;text-align:left}.bar{display:inline-block;height:8px;background:#2456a6;vertical-align:middle}`;

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function indexPage(): string {
  const rows = (Object.keys(POINTS) as PointId[]).map((p) => {
    const cases = loadCases(p);
    const labels = loadLabels(p);
    const done = cases.filter((c) => labels.has(c.id)).length;
    const proposed = cases.filter((c) => !labels.has(c.id) && c.proposal?.label).length;
    return `<tr><td><a href="/p/${p}">${p}</a></td><td>${esc(POINTS[p].about)}</td><td>${cases.length}</td><td>${done}</td><td>${proposed}</td></tr>`;
  });
  return page(
    "Etiquetado",
    `<h1>Etiquetado de casos de Decisión</h1><table><tr><th>punto</th><th></th><th>casos</th><th>etiquetados</th><th>con propuesta sin confirmar</th></tr>${rows.join("")}</table>`,
  );
}

function probsTable(c: Case): string {
  const p = POINTS[c.point];
  const s = p.prodSignals(c.prod.answers, c);
  return `<table>${Object.entries(s)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${Number.isFinite(v) ? v.toFixed(3) : "—"}</td><td><span class="bar" style="width:${Math.round((Number.isFinite(v) ? v : 0) * 200)}px"></span></td></tr>`)
    .join("")}</table>`;
}

function casePage(point: PointId, index: number): string {
  const cases = loadCases(point);
  const labels = loadLabels(point);
  if (cases.length === 0) return page(point, `<p>No hay casos de ${point}. Corré <code>npm run evald -- extract</code>.</p><p><a href="/">volver</a></p>`);
  const i = Math.max(0, Math.min(index, cases.length - 1));
  const c = cases[i];
  const current = labels.get(c.id);
  const options = POINTS[point].labels(c);
  const prod = prodOutcome(c);
  const nextOpen = cases.findIndex((x, j) => j > i && !labels.has(x.id));
  const buttons = options
    .map((o, k) => {
      const cls = [current?.label === o ? "cur" : "", c.proposal?.label === o ? "prop" : ""].join(" ");
      return `<button class="${cls}" data-label="${esc(o)}" aria-label="${esc(o)}">${k + 1}. ${esc(o)}${c.failed.includes(o) ? " (falló antes)" : ""}</button>`;
    })
    .join("");
  const status = current
    ? `Etiqueta actual: <b>${current.ambiguous ? "ambiguo" : esc(current.label ?? "")}</b> (${current.source})`
    : "Sin etiqueta";
  const proposal = c.proposal ? `Propuesta de la traza: <b>${esc(c.proposal.label ?? "revisar")}</b> — ${esc(c.proposal.why)}` : "Sin propuesta";
  const body = `<p><a href="/">puntos</a> · <b>${point}</b> — ${esc(POINTS[point].about)} · caso ${i + 1} de ${cases.length}
  · <a href="/p/${point}?i=${i - 1}">← anterior</a> · <a href="/p/${point}?i=${i + 1}">siguiente →</a>${nextOpen >= 0 ? ` · <a href="/p/${point}?i=${nextOpen}">próximo sin etiqueta</a>` : ""}</p>
  <p class="small muted">${esc(c.id)} · traza ${esc(c.origin.trace)} · consulta ${c.origin.seq}</p>
  <pre>${esc(c.state)}</pre>
  <p>Prod decidió: <b>${esc(prod)}</b> · ${proposal}</p>
  ${probsTable(c)}
  <p>${status}</p>
  <div class="row">${buttons}<button data-ambiguous="1">a. ambiguo</button>${c.proposal?.label ? `<button class="prop" data-label="${esc(c.proposal.label)}">p. confirmar propuesta</button>` : ""}<a href="/p/${point}?i=${nextOpen >= 0 ? nextOpen : i + 1}"><button>s. saltar</button></a></div>
  <p><input id="note" placeholder="nota (opcional)" style="width:60%;padding:6px"></p>
  <script>
  const go=(body)=>fetch('/label',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({point:${JSON.stringify(point)},id:${JSON.stringify(c.id)},note:document.getElementById('note').value||undefined,...body})}).then(r=>{if(r.ok)location.href='/p/${point}?i=${nextOpen >= 0 ? nextOpen : i + 1}';else r.text().then(alert)});
  document.querySelectorAll('button[data-label]').forEach(b=>b.onclick=()=>go({label:b.dataset.label}));
  document.querySelectorAll('button[data-ambiguous]').forEach(b=>b.onclick=()=>go({ambiguous:true}));
  const opts=${JSON.stringify(options)};const prop=${JSON.stringify(c.proposal?.label ?? null)};
  addEventListener('keydown',e=>{if(e.target.tagName==='INPUT')return;const n=Number(e.key);if(n>=1&&n<=opts.length)go({label:opts[n-1]});else if(e.key==='p'&&prop)go({label:prop});else if(e.key==='a')go({ambiguous:true});else if(e.key==='s')location.href='/p/${point}?i=${nextOpen >= 0 ? nextOpen : i + 1}';else if(e.key==='ArrowLeft')location.href='/p/${point}?i=${i - 1}';else if(e.key==='ArrowRight')location.href='/p/${point}?i=${i + 1}';});
  </script>`;
  return page(`${point} ${i + 1}`, body);
}

async function readBody(req: IncomingMessage): Promise<string> {
  let s = "";
  for await (const chunk of req) s += chunk;
  return s;
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": `${type}; charset=utf-8` });
  res.end(body);
}

export function startLabelServer(port: number): Promise<void> {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "POST" && url.pathname === "/label") {
        const body = JSON.parse(await readBody(req)) as { point: string; id: string; label?: string; ambiguous?: boolean; note?: string };
        if (!(body.point in POINTS)) return send(res, 400, "text/plain", "punto desconocido");
        const point = body.point as PointId;
        const c = loadCases(point).find((x) => x.id === body.id);
        if (c === undefined) return send(res, 400, "text/plain", "caso desconocido");
        if (!body.ambiguous && (body.label === undefined || !POINTS[point].labels(c).includes(body.label))) return send(res, 400, "text/plain", "opción inválida");
        const label: Label = {
          id: c.id,
          label: body.ambiguous ? null : (body.label ?? null),
          ...(body.ambiguous ? { ambiguous: true } : {}),
          source: "user",
          ...(body.note ? { note: body.note } : {}),
          at: new Date().toISOString(),
        };
        saveLabel(point, label);
        return send(res, 200, "text/plain", "ok");
      }
      const m = url.pathname.match(/^\/p\/([a-z_]+)$/);
      if (m && m[1] in POINTS) return send(res, 200, "text/html", casePage(m[1] as PointId, Number(url.searchParams.get("i") ?? "-1") >= 0 ? Number(url.searchParams.get("i")) : firstOpen(m[1] as PointId)));
      return send(res, 200, "text/html", indexPage());
    } catch (e) {
      send(res, 500, "text/plain", e instanceof Error ? e.message : String(e));
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
}

function firstOpen(point: PointId): number {
  const labels = loadLabels(point);
  const i = loadCases(point).findIndex((c) => !labels.has(c.id));
  return i < 0 ? 0 : i;
}
