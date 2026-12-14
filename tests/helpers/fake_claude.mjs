// Un `claude` falso para las pruebas de `ClaudeCodeProvider`. Lee el encargo por la entrada estándar y actúa según palabras clave que lleva (la carpeta de trabajo
// aparece en el encargo, así que su nombre sirve para elegir el caso): ASKME pregunta, SLOWLY tarda, FAILNOW falla; si no, crea `hecho.txt`. Con `--resume`
// escribe la respuesta en `respuesta.txt`. Con FAKE_CLAUDE_LOG guarda los argumentos.
import fs from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log("1.0.0 (fake)");
  process.exit(0);
}
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(argv)}\n`);
let input = "";
process.stdin.setEncoding("utf8").on("data", (d) => (input += d)).on("end", async () => {
  const reply = (text) => console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text, session_id: "sess-1" }));
  if (argv.includes("--resume")) {
    fs.writeFileSync("respuesta.txt", input);
    return reply(`Listo.\n{"status": "done", "summary": "Usé la respuesta: ${input.trim()}"}`);
  }
  if (input.includes("FAILNOW")) return reply('No pude.\n{"status": "failed", "summary": "Falta el compilador."}');
  if (input.includes("ASKME")) return reply('{"status": "needs_user", "summary": "", "question": "¿Qué versión de Node uso?"}');
  if (input.includes("SLOWLY")) await new Promise((r) => setTimeout(r, 1500));
  fs.writeFileSync("hecho.txt", "ok");
  reply('Creé el archivo.\n{"status": "done", "summary": "Creé hecho.txt con el contenido pedido."}');
});
