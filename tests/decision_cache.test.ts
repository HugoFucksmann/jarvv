/** Caché de decisiones entre tareas (`models/decisionCache.ts`): la misma consulta no vuelve al servidor; otra consulta, otro modelo o una respuesta inválida sí. */

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

import { ConfigManager } from "../src/core/config/manager.ts";
import type { JarvisConfig } from "../src/core/config/schema.ts";
import { Decision20Engine } from "../src/core/models/decision.ts";
import { DecisionCache } from "../src/core/models/decisionCache.ts";
import { DecisionValidationError } from "../src/core/models/transport.ts";

let server: http.Server;
let baseUrl = "";
let requests = 0;
let reply = (): string => JSON.stringify({ answers: { request_complete: { noul: 0.8 } } });

before(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      requests++;
      res.writeHead(200, { "content-type": "application/json" }).end(reply());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

const config = (overrides: Partial<JarvisConfig> = {}): JarvisConfig => ({
  ...ConfigManager.getConfig(),
  decisionUrl: baseUrl,
  decisionModel: "decision-test",
  decisionMaxContext: 4096,
  decisionTimeoutMs: 5000,
  ...overrides,
});

test("la misma consulta se responde desde la caché, con la misma respuesta y sin petición HTTP", async () => {
  requests = 0;
  const engine = new Decision20Engine(() => config(), undefined, new DecisionCache());
  const first = await engine.checkCompletion({ view: "REQUEST: abrir notas" });
  const second = await engine.checkCompletion({ view: "REQUEST: abrir notas" });
  assert.equal(requests, 1);
  assert.equal(second.requestComplete, first.requestComplete);
  assert.equal(second.rawOutput, first.rawOutput);
  assert.equal(second.rawInput, first.rawInput);
  assert.equal(second.timing?.durationMs, 0);
});

test("otra consulta u otro modelo vuelven al servidor", async () => {
  requests = 0;
  const cache = new DecisionCache();
  let model = "decision-test";
  const engine = new Decision20Engine(() => config({ decisionModel: model }), undefined, cache);
  await engine.checkCompletion({ view: "REQUEST: a" });
  await engine.checkCompletion({ view: "REQUEST: b" });
  model = "decision-otro";
  await engine.checkCompletion({ view: "REQUEST: a" });
  assert.equal(requests, 3);
});

test("sin caché se consulta siempre (eval y scripts)", async () => {
  requests = 0;
  const engine = new Decision20Engine(() => config());
  await engine.checkCompletion({ view: "REQUEST: x" });
  await engine.checkCompletion({ view: "REQUEST: x" });
  assert.equal(requests, 2);
});

test("una respuesta inválida no se guarda", async () => {
  requests = 0;
  const engine = new Decision20Engine(() => config(), undefined, new DecisionCache());
  reply = () => JSON.stringify({ answers: { request_complete: { noul: 7 } } });
  await assert.rejects(() => engine.checkCompletion({ view: "REQUEST: y" }), DecisionValidationError);
  reply = () => JSON.stringify({ answers: { request_complete: { noul: 0.3 } } });
  const ok = await engine.checkCompletion({ view: "REQUEST: y" });
  assert.equal(ok.requestComplete, 0.3);
  assert.equal(requests, 2);
});

test("la caché sale por lo menos usado al pasarse del tope", () => {
  const cache = new DecisionCache({ maxEntries: 2 });
  const entry = { answers: { k: { noul: 0.5 } }, rawOutput: "{}" };
  cache.set("a", entry);
  cache.set("b", entry);
  cache.get("a");
  cache.set("c", entry);
  assert.equal(cache.size, 2);
  assert.notEqual(cache.get("a"), undefined);
  assert.equal(cache.get("b"), undefined);
});
