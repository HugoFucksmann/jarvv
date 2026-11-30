# Auditoría de sobreingeniería en el flujo del agente (`src/`)

> **Fecha:** 2026-11-30 · **Alcance:** `src/core/engine/`, `src/core/ctx/`, `src/core/tools/`, `src/core/models/decision.ts` y `jarvis-config.json`  
> **Criterio:** se documentan únicamente los puntos donde hay **sobreingeniería verificada en el código vigente** (sin editar `src/`).

---

## Alcance y qué NO es sobreingeniería

Antes de enumerar hallazgos, conviene dejar explícito qué partes del flujo **están justificadas** por el presupuesto de hardware (~8 GB de VRAM compartidos entre `qwen3.5:4b-text` y `d3:2b-text`) y **no** se consideran sobreingeniería:

- **D0 (`classifyRequest`)**: evita llamadas al generativo en `chat` (incluyendo el doble intento de `pending.ts:59-64` ante lista vacía) y en `single` sin hilo saltea `pending`, conservando el pedido literal. Cruzar `kind` y `multi` en la misma consulta es válido para separar mejor con un modelo de 2B.
- **Separación D1 (`chooseRoute`) → D2 (`chooseTool`)**: mantener 6 rutas antes de elegir entre 1 y 8 herramientas evita saturar al 2B con las 23 herramientas visibles juntas (`src/core/tools/manifest.ts:179-435`) y habilita el atajo de 0 ms en rutas de 1 herramienta (`decision.ts:250-260`).
- **Etapas condicionales y atajos deterministas**: `detectContinuation` (solo con tarea previa en RAM), `readSelection` (solo si hay más de 3 lecturas aprobadas), `postconditionOf` y `knownVerifyAnswers` (evitan D4 en escrituras de disco y lecturas deterministas). No corren en todos los pasos.

---

## Hallazgos de sobreingeniería verificados

### 1. Sub-motor de `probes` activo en `verifyCall` sin consumidores `[MEJORA]`

- **Dónde:** `src/core/tools/probes.ts`, `src/core/engine/probes.ts` (`runProbes`, `probeCallOf`), `src/core/engine/verify.ts:82-88` (`withProbes`), más el cableado en `contracts.ts`, `env.ts`, `capture.ts` y `decision.ts`.
- **Qué ocurre:** Toda llamada aprobada en `verifyCall` pasa por `withProbes`, que consulta `probesOf(...)` del catálogo. Sin embargo, **0 de las 23 herramientas visibles** de `src/core/tools/manifest.ts` declaran `probes`.
- **Por qué es sobreingeniería:** Se sostiene un sub-motor completo con compuertas (`GATE_MIN`), estado propio, trazas y contratos en el camino crítico de verificación sin ninguna herramienta que lo utilice hoy.

### 2. Capas apiladas y contradictorias en el cierre reactivo `[CRÍTICO]`

- **Dónde:** `src/core/engine/coverageShadow.ts`, `src/core/engine/completion.ts`, `src/core/engine/requirements.ts`, `src/core/models/decision.ts:357-360` y `jarvis-config.json:55`.
- **Qué ocurre:** Al vaciarse la lista reactiva (`src/core/engine/runTask.ts:162-172`), se superponen mecanismos que se contradicen entre sí:
  1. **Un «modo sombra» gobierna un atajo de producción:** `coverageShadow.ts:7` declara que *«no cambia la lista, los contadores ni el contexto»*, pero la línea 26 asigna `env.state.listCoverage = covers` y `completion.ts:86` lo usa por defecto (`closeByListCoverage: true` en `jarvis-config.json:55`) para saltear D5 si `listCoverage >= 0.99`. Además, el `catch {}` silencioso de `coverageShadow.ts:28-30` hace que una falla puntual cambie en silencio qué algoritmo cierra la tarea.
  2. **El atajo «rápido» cuesta más que D5:** `closeByListCoverage` pretende evitar **1 llamada** al 2B (D5), pero antes de retornar `"list_covered"` ejecuta `findRequirementGaps` (`completion.ts:87-91`), que lee hasta `256 KB` síncronos del disco (`deliverableText` en `requirements.ts:67`) y dispara **3 consultas paralelas** al 2B (`decision.ts:357-360`), con `DELIVERED_MIN = 0.5` documentado en `requirements.ts:33` como *«Sin medir todavía»*.
  3. **Base circular:** `coverageShadow.ts:4-5` existe porque la primera lista de `pending` puede omitir partes del pedido, pero `requirements.ts` fija **esa misma primera lista** (`runTask.ts:140`: `requirements = [...list.pending]`) como libro oficial de requisitos (y queda en `null` si D0 clasificó `single` o la lista tuvo 1 ítem).

### 3. Regenerar toda la lista tras un fallo y compensarlo con parches léxicos `[ADVERTENCIA]`

- **Dónde:** `src/core/engine/pending.ts`, `src/core/engine/reactiveList.ts:134-172`, `src/core/engine/pendingList.ts` y `src/core/engine/dependencies.ts`.
- **Qué ocurre:** Cuando falla un paso en reactivo, `generatePending` pide al modelo generativo que vuelva a emitir **la lista completa** en lugar de reescribir únicamente el ítem fallido.
- **Por qué es sobreingeniería:** Como el modelo al regenerar toda la lista puede borrar ítems futuros, repetir ítems cumplidos o saltarse el fallido, el motor tuvo que construir alrededor toda una capa defensiva (reconocida como deuda en `reactiveList.ts:134-135` y `docs/pendientes/PENDIENTES_CODIGO.md:117`):
  - reconciliación por similitud léxica (`reconcileList`, `sameItem`),
  - detección de salto (`skips_failed_item`) más una etapa de decisión extra (`dependentsOf` en `dependencies.ts`),
  - control de `identical_rewrite` / `identical_retry` (`maxListRewriteRetries`),
  - y la guarda `COMPLETION_INCOMPLETE_BELOW` (`0.25`) para reabrir cuando `reconcileList` vacía la lista por parecido.

### 4. Dos motores paralelos (`runReactive` / `runDeliberative`) `[ADVERTENCIA]`

- **Dónde:** `src/core/engine/runTask.ts:79-250`, `src/core/engine/planner.ts`, propagado a `stepLoop.ts`, `completion.ts`, `recoveryShadow.ts`, `probes.ts`, `ctx/validate.ts`, `ctx/closure.ts`, `src/core/types/waiting.ts` y cinco vistas en `ctx/views/`.
- **Qué ocurre:** En vez de usar un solo bucle de ejecución y pausar al inicio cuando hace falta aprobación del plan, el modo `deliberative` sostiene un segundo motor completo (`generatePlanFromView`, `forPlan`, `planClosure`, `superseded`, `confirmPlan`) que quedó desalineado respecto a todas las mejoras del modo reactivo:
  - No tiene `detectContinuation` / hilo, ni D0, ni `REQUEST:` en `forArgs` (`ctx/views/args.ts:49`).
  - Fija la ruta de antemano en `stepLoop.ts:96` (si `qwen3.5:4b` elige mal `route`, obliga a fallar el paso y gastar un replan completo en vez de usar D1).
  - No usa `askStuck`, ni las reglas de recuperación del reactivo, ni chequea `stepsExhausted` (`limits.ts:59`) dentro de su bucle.
  - Su campo diferencial (`expected` por paso) ya mostró en `docs/evaluacion/limitaciones/d3-2b.md:40` empeorar D4 (`8/12` vs `12/12` sin `expected`), y `PlanApprovalOutcome` (`src/core/types/waiting.ts:58-61`) ni siquiera permite editar pasos directamente sin regenerar todo el plan con el modelo.

---

## Cómo resolvería estos 4 puntos

1. **Limpiar código muerto y separar estrictamente telemetría de control:**
   - Retirar `probes` del camino activo de `verifyCall` mientras `0` herramientas las declaren (o dejar la regla puntual en `postcondition.ts` si hiciera falta en el futuro).
   - Dejar `coverageShadow` como telemetría pura sin mutar `env.state.listCoverage` ni gobernar ramas de cierre.
2. **Dejar un único criterio claro de cierre (sin apilar atajos más caros que la etapa evitada):**
   - Retirar `findRequirementGaps` (`requirements.ts`) de producción mientras sus umbrales no estén medidos y demostrados en trazas reales; elimina lectura síncrona de `256 KB` y 3 consultas paralelas al 2B por cierre.
   - Conservar un solo flujo de cierre por tarea completada: verificación de artefactos determinista cuando aplique + una sola consulta de confirmación (`D5` o `pending` si D5 duda), sin mezclar `coverageShadow` con `closeByListCoverage`.
3. **Reescritura de un solo ítem en `pending` tras fallo:**
   - Cambiar la consulta tras paso fallido para que el modelo generativo devuelva únicamente el ítem de reemplazo (`{ "item": "..." }`) y el código conserve intacto el resto de la cola.
   - Al hacerlo, dejan de ser necesarios `reconcileList` sobre ítems futuros, `skips_failed_item`, `dependentsOf` (`dependencies.ts`) y la reapertura por `COMPLETION_INCOMPLETE_BELOW`.
4. **Eliminar el motor deliberativo paralelo y llevar la revisión/edición de plan sobre `pending`:**
   - **Retirar** `runDeliberative`, `planner.ts` (`generatePlan` / `generatePlanFromView`), `forPlan`, `planClosure`, `superseded` y todas las bifurcaciones `mode === "deliberative"` en `ctx/`, `ctx/views/*` y el motor, dejando un único ejecutor reactivo.
   - **Conservar el caso de uso de tareas largas mediante un paso previo opcional sobre `pending`:**
     1. Cuando el usuario solicita confirmar el plan (o en pedidos largos con `>= 2` ítems), corre `generatePending` como hoy para armar la lista inicial.
     2. Antes de ejecutar el primer paso, la tarea pausa (`requestPlanApproval`) mostrando esa lista de `pending`.
     3. El usuario puede **aprobar**, **editar/reordenar/borrar ítems directamente** (actualizando la lista en código vía `list.seed(editedItems)` sin gastar otra llamada al modelo), **pedir ajustes por texto** (`generatePending` con feedback) o **cancelar**.
     4. Una vez aprobado o editado, el resto de la tarea corre íntegramente en el bucle reactivo pulido (`thread`, D1 por paso, `forArgs` con `REQUEST:`, `askStuck`, topes unificados y D5 al cierre).

---

## Contexto técnico adicional del proyecto

Referencias fácticas verificadas en el repositorio sobre invariantes, acoplamientos y cobertura de pruebas que rodean a los módulos auditados:

### 1. Fronteras entre capas y suite de verificación (`tests/architecture.test.ts`, `package.json`)

- `src/core/ctx/` no puede importar nada fuera de `ctx/` ni paquetes externos (solo módulos `node:*`).
- `src/core/engine/` no puede importar `src/core/models/`, `src/tools/`, `src/server/`, `src/telegram/` ni `src/voice/`; toda interacción con modelos o herramientas entra por `src/core/contracts.ts`.
- `src/core/models/`, `src/core/contracts.ts`, `src/core/render/`, `src/core/tools/`, `src/core/policy/`, `src/core/trace/` y `src/core/mcp/` no pueden importar `src/core/engine/`.
- `src/telegram/` y `src/voice/` no pueden importar `src/core/engine/` ni `src/core/models/`; consumen la API HTTP y tipos compartidos (`core/ctx/`, `core/types/`).
- Comandos de validación definidos en `package.json`:
  - `npm run lint` (`tsc --noEmit && biome lint --reporter=summary`)
  - `npm test` (ejecuta la suite de pruebas en `tsx --test`)
  - `npm run build` (`vite build`)

### 2. Persistencia de tareas en disco e invariantes de `core/ctx/`

- `TaskManager.restoreFromDisk()` (`src/core/tasks.ts:338-374`) reconstruye tareas desde `data/tasks/*.jsonl` mediante `readTaskLog` (`src/core/taskLog.ts`) y `parseSnapshot` (`src/core/ctx/snapshot.ts`, `CONTEXT_VERSION = 1`). Si un log no pasa validación de esquema/invariantes, queda registrado en `unreadable`.
- `src/core/ctx/validate.ts` y `src/core/ctx/snapshot.ts:124` acoplan campos del paso al modo de la tarea:
  - En `"reactive"`: `plans` está rechazado (`validate.ts:123`), `step.superseded === true` está rechazado (`validate.ts:254`, `snapshot.ts:124`) y cada `step` exige `planId === null`, `route === null` y `expected === null` (`validate.ts:157-160`).
  - En `"deliberative"`: cada `step` exige `planId`, `route` y `expected` no nulos (`validate.ts:161-165`).
- Precedente de compatibilidad hacia atrás en `src/core/ctx/types.ts:20-29`: `STOP_REASONS` conserva `"security_denied"` documentado como valor histórico para poder deserializar trazas y logs viejos aunque el motor ya no lo emita.

### 3. Superficie acoplada fuera de `core/engine/`

- **Tipos de espera (`src/core/types/waiting.ts:43-61`):** `PlanApprovalRequest.steps` espera `{ id, instruction, route, expected }` y `PlanApprovalOutcome` solo modela `{ kind: "approved" }`, `{ kind: "rejected", instruction: string | null }` y `{ kind: "cancelled" }` (sin payload para devolver una lista de ítems editados directamente).
- **API HTTP (`src/server/jarvisRouter.ts:137-166`) y `TaskManager` (`src/core/tasks.ts:297-309`):** `POST /process` valida `mode` contra `TASK_MODES`; `/confirm-plan`, `/modify-plan` (exige `feedback` no vacío) y `/reject-plan` exigen `taskId` y `waitId` y delegan en `approvePlan` / `modifyPlan` / `rejectPlan`.
- **Interfaz web (`ui/`):**
  - Selector/entrada de modo y envío: `ui/components/TopBar/components/ModeSelector.tsx`, `ui/components/PromptInput/PromptInput.tsx`, `ui/App.tsx` (y `EnvironmentModal.tsx` lista `maxReplans`).
  - Panel de aprobación de plan (`PlanReview.tsx`) y seguimiento (`ProcessFlow.tsx`, `TaskOverview.tsx`, `StepTimeline.tsx`, `StepItem.tsx`, `FailureAnalysis.tsx`): leen `task.task.mode`, `task.plans`, `step.superseded`, `step.planId`, `step.expected` y `replans_exhausted`. `PlanReview` muestra `route`/`instruction`/`expected` por etapa y actualmente solo dispara `confirm`, `reject` o `modify(feedback)`.
- **Telegram (`src/telegram/`):** `config.ts` (`TelegramMode`), `commands.ts` (`/modo deliberative`), `waitingPrompt.ts:29-37` (`w.kind === "plan"` con `callback_data` `pa:`, `pm:`, `pr:`) y `progress.ts:26, 78, 102-127` (`superseded`).
- **Trazas (`src/core/trace/`):** `format.ts:340-356` filtra `!step.superseded` en alertas y muestra `step.route` y `step.expected`; `recorder.ts:205-207` enlaza operaciones `add` sobre `plans`.

### 4. Configuración, memoización, sombras y archivos paralelos

- **Flags en `src/core/config.ts:98-107`:** `closeByListCoverage` (default `true`), `recoveryShadow` (default `true`), `completionCoverageGuard` (default `false`), `reviewReads` (default `false`) y `reviewFullView` (default `false`). Los cuatro primeros viajan por `EngineDeps` (`src/core/contracts.ts:447-453`); `reviewFullView` se lee directo en `src/core/models/decision.ts:282`.
- **Diferencia entre sombras existentes:** `recoveryShadow.ts` consulta `deps.recoveryShadow?.() === true`, corre aislado en `try/catch`, no muta `env.state` ni modifica el flujo y únicamente registra un evento `llm` de etapa `"recovery"`; en cambio `coverageShadow.ts` asigna `env.state.listCoverage`.
- **Memoización y captura (`src/core/engine/env.ts:38-76`, `src/core/engine/capture.ts`, `src/core/engine/state.ts`):** `memoizeDecision` y `captureDecision` envuelven explícitamente los métodos de `IActionDecision` (`checkRequirements`, `checkDependencies`, `selectReads`, `checkCoverage`, `probe`, `continuation`, `firstQuery`), mientras `TaskExecutionState` mantiene `listCoverage` y `lastCompletion`.
- **Prompt duplicado sin uso:** `src/core/models/prompts_new.ts` coexiste con `src/core/models/prompts.ts` y tiene `0` imports en `src/` y `tests/`.

### 5. Tests y golden snapshots vinculados

- **Golden snapshot de prompts (`tests/render.golden.test.ts` + `tests/__golden__/render.json`):** compara texto exacto renderizado para `reactive` y `deliberative` (incluyendo `planInput`, `pendingInput`, `forArgs`, `forRoute`, `forVerify`). Cambios en vistas o renderizadores requieren actualizar explícitamente el snapshot (`UPDATE_GOLDEN=1 npm test`). En `tests/render.golden.test.ts:48` además se llama a `renderArgsView(ctx, "start_process")`.
- **Tests por módulo/área auditada:**
  - Deliberativo, contexto y sincronización UI: `tests/flow_deliberative.test.ts`, `tests/ctx_views.test.ts`, `tests/ui_ops_sync.test.ts`, `tests/limits.test.ts`, `tests/render.test.ts`, `tests/fixtures.ts`.
  - Lista reactiva y reconciliación léxica: `tests/reactive_list.test.ts`, `tests/logic.test.ts` (`reconcileList`, `sameItem`), `tests/pending_view.test.ts`.
  - Cierre, cobertura, requisitos, dependencias y memoización: `tests/engine.test.ts`, `tests/requirements.test.ts`, `tests/decision_memo.test.ts`.

