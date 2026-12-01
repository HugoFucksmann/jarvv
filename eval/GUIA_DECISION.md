# Guía del modelo de Decisión (D) para quien trabaja en `eval/`

Leer **antes** de tocar un prompt, una variante o un dataset de una etapa de decisión. Es una entrada corta: lo que ya se sabe, lo que no vale la pena probar y cómo medir sin engañarse. El detalle histórico está en los documentos enlazados al final; si algo de acá lo contradice una medición nueva y bien hecha, actualizar esta guía.

> **Estado (2026-11-23).** Los datasets y las variantes de decisión anteriores se eliminaron y se rehacen (`docs/evaluacion/INSTRUCCIONES_AGENTE_DATASETS.md`). Las cifras y los nombres de datasets de esta guía son históricos: sirven como contexto de lo que se aprendió, no como línea base vigente. Además, las opciones de `route` y `tool_choice` ahora son siempre las del backend y cada variante declara su `mode` (`prompt` o `structure`; ver `REFERENCIA.md` §4).

Etapas de decisión del eval: `d0`, `route`, `tool_choice`, `args_review`, `result_verification`, `fragment_judge`, `d5`, `continuation`, `requirements`, `dependencies`, `read_selection`, `list_coverage` (`arguments`, `pending`, `question` y `final` son del generativo, no de este modelo).

---

## 1. Qué es D

D (`d3:2b-text` en Ollama, endpoint `/v1/systemone`) **no razona ni genera texto**: recibe preguntas y devuelve **probabilidades por opción**. El **código** de Jarvis lee esas probabilidades y toma la decisión (umbrales, combinaciones, mapeo a un resultado). El rendimiento depende de **qué preguntas se le hacen** y de **cómo se combinan** sus respuestas.

Entrada (`DecisionInput`):
- `state`: texto de contexto (qué se pidió, el paso, el resultado, los errores…).
- `questions`: diccionario de preguntas.

Salida: probabilidades por opción de cada pregunta.

Tipos de pregunta:
- `noul`: verdadero/falso, con criterios para `true` y para `false`.
- `choice`: multiopción, con criterios por cada clave.

### Cómo combinar preguntas (la palanca principal)

Una decisión no tiene por qué salir de una sola pregunta. Se pueden hacer varias en el mismo request y combinarlas **en código**:

| Patrón | Ejemplo |
|---|---|
| Varias `noul`, todas deben dar `true` (AND) | `valid` y `has_info` ambas altas |
| Una `noul` invertida como alarma (`true` = hay problema) | se pasa si da bajo |
| Un `choice` solo | gana la opción de mayor probabilidad |
| `choice` + `noul` cruzados | el `choice` dice «approved» 0,8 pero la `noul` de alcance da 0,3 → no pasa |
| Umbral propio por pregunta | no tiene que ser 0,5 |
| Mapeo a salida según qué pregunta falla | falla A → `args_invalid`; falla B → `info_missing` |

### Principios de redacción de preguntas

- **Una pregunta mide un solo eje.** Si hay una «y» que mezcla dos condiciones, se separa en dos.
- Si una pregunta no cubre todos los casos, usar 2 o 3.
- **Criterios concretos** (qué se ve en la entrada cuando es `true` / `false`), nunca vagos («correcto», «bien»).
- En preguntas invertidas, decir explícito que `true` = problema.
- Los umbrales se calibran con casos reales, no a ojo.

---

## 2. Reglas del terreno (verificadas en este repo)

### 2.1 Determinismo: no repetir corridas
D trabaja con **temperatura 0**. Si ningún carácter de la entrada cambia, la salida es idéntica. Consecuencias:
- `--repeat=N` con N > 1 **no aporta nada** en etapas de decisión (la diferencia medida entre repeticiones es 0,000; las pequeñas diferencias entre corridas, ±1–2 casos, vienen de cambios de contexto o de carga, no de azar de muestreo).
- El motor memoiza (`memoizeDecision`, por tarea): la misma consulta repetida no vuelve a ir al modelo. Un prompt que da una respuesta mala la dará mala **siempre** con ese texto.
- Lo único que cambia resultados: el **texto** (prompt/estado) o el **dataset**.

### 2.2 El modelo casi no lee
- D es un modelo de 2B: **reacciona poco a textos largos**. Prompts cortos y rótulos claros ganan. Ejemplo medido: `args_review_compact` (solo objetivo, pedido y llamada candidata) 72,9 % contra `prod` 62,5 %, y además más rápido.
- **Los nombres de las claves no importan**: cambiar `ok` por `step_accomplished` dio resultados idénticos (cambio medio de probabilidad 0,0005). No gastar variantes en renombrar claves; lo que pesa es el texto de `instructions` y `criteria`.
- Lo que el modelo ve en la entrada pesa más que lo que se le explica: **sigue un `Expected` malo** (con `done_when` mal escritos a propósito acierta 3/18; sin ellos 18/18). Todo lo que se le pone en `state` lo toma como verdad.
- **Palabras sueltas del paso mueven la respuesta** («Mover» con `Copy-Item` → 0,08; «Pasar»/«Trasladar» → 0,95–0,98). Un cambio de redacción mueve casos ajenos: validar siempre contra todo el dataset, no solo contra el caso que se quería arreglar.

### 2.3 Opciones parecidas = el 2B elige peor
Con opciones **cercanas** (p. ej. `rewrite_item` vs `replan`) el modelo se confunde; con opciones bien separadas acierta. Al diseñar una pregunta: criterios que difieran en **una señal observable** (un dato presente en el estado), no en matices.

### 2.4 Las probabilidades no están calibradas
Un 0,9 no significa «90 % de acierto». No usar la probabilidad como medida de confianza sin medirla antes en el dataset (curva acierto vs. umbral). Los umbrales de producción se calibraron por etapa:

| Umbral | Valor | Dónde |
|---|---|---|
| `NOUL_APPROVE` | 0,6 | `engine/verify.ts` (verificación: corte de `cumple`) |
| `OK_APPROVE` | 0,3 | `engine/verify.ts` (verificación: corte de `ok`) |
| `REVIEW_APPROVE` | 0,6 | `engine/verify.ts` (revisión de argumentos) |
| `BUDGET.sensitiveApprove` | 0,65 | `budget.ts` (revisión estricta de acciones sensibles) |
| `COMPLETION_APPROVE` | 0,75 | `engine/completion.ts` (cierre de tarea reactiva, D5) |
| `CONTINUATION_APPROVE` | 0,3 | `engine/thread.ts` |
| `JUDGE_FOUND` | 0,5 | `tools/web/webSearchProvider.ts` |

(Leerlos del código antes de citarlos: pueden haber cambiado.)

### 2.5 Tamaño de contexto
El modelo de producción se carga con `num_ctx` 16384 (`d3:2b-text`, ver `docs/operacion/OLLAMA_MODELOS_TEXTO.md`). Si en una máquina Ollama lo carga con 4096 u 8192 por defecto, un `state` largo se **trunca en silencio** y los resultados cambian sin avisar. Si una corrida da números raros, comprobar el contexto cargado antes de culpar al prompt. Los resultados de laboratorio solo son comparables entre sí con el mismo modelo y el mismo contexto.

### 2.6 Qué cuesta cada error
En decisiones **no todos los errores valen igual**; siempre reportar por separado:
- En aprobaciones (`args_review`, `result_verification`, `d5`): **falsos aprobados** (pasa algo malo) vs **falsos rechazos** (se bloquea algo bueno, el usuario lo paga con una tarea que no avanza).
Un porcentaje global alto puede esconder un error caro.

---

## 3. Cómo medir bien

1. **Primero el oráculo**: `--client=oracle` debe dar 100 % sobre un dataset nuevo (valida casos y graders). **Solo vale con `prod`**: con variantes da error de configuración. Una variante se valida con `--client=mock --dry-run` (muestra el prompt que se enviaría) y luego con el modelo real.
2. **Una variable por variante.** El nombre y el comentario de cabecera dicen la hipótesis y el dataset que la mide. La composición `a+b` no existe (el cargador la rechaza): para combinar dos ideas, crear una variante nueva después de medir cada una.
3. **Reportar caso por caso**: qué casos mejoran y cuáles regresan, no solo el porcentaje; falsos aprobados/rechazados; qué dataset se usó para ajustar y cuál para validar.
4. **No ajustar y validar en el mismo dataset.** Una diferencia de 1–3 casos está dentro del ruido; con n < 50, +3 puntos no es significativo (usar comparación pareada, McNemar, antes de afirmar que una variante gana).
5. **Cuidado con los datasets chicos.** Con pocos casos sirve para explorar, **no para decidir**. Ampliar con casos reales antes de adoptar un prompt.
6. **No tocar `src/`** desde una variante. Una variante vive en `eval/variants/<etapa>/` y reemplaza **builders enteros** de `DECISION_PROMPTS`/`PROMPTS` (se fusionan con `effectivePrompts`). Si el cambio necesita código, anotarlo como **(requiere código)** y probarlo simulándolo en el dataset.

### Comandos

```powershell
npm run eval -- --client=oracle --dataset=route_16_cases --stages=route
npm run eval -- --dataset=route_16_cases --stages=route --variant=prod,mi_variante
npm run eval -- --dataset=route_16_cases --stages=route --ids=r-01 --dry-run --client=mock
```

- Los **archivos** `.jsonl` se resuelven por nombre corto en cualquier subcarpeta (ej. `--dataset=route_16_cases`); para correr una **carpeta** entera hay que pasar la ruta (`--dataset=eval/datasets/route`), porque el resolvedor corto busca archivos y globs, no nombres de subcarpetas.
- Los resultados van a `eval/results/` (ignorado por git).
- Una corrida mide una variante contra `prod` en los mismos casos: incluir siempre `prod` en `--variant`.

---

## 4. Lo que no funcionó (verificado)

Cada punto tiene su evidencia en el documento enlazado. **No volver a probarlo sin una hipótesis nueva.**

- **Repetir corridas (`--repeat`) con D**: no mide nada (temperatura 0). Ver 2.1.
- **Cambiar nombres de claves** de las preguntas: sin efecto (D4: 131/172 en las cuatro redacciones). Ver 2.2.
- **`tool_fit` como pregunta de D3**: da 0,06–0,07 a comandos correctos; juzga el contenido del comando, no el tipo de herramienta (causa de falsos `tool_rejected`).
- **Preguntas binarias de D3 con regla en código como reemplazo de la pregunta única** (`args_grounded`, `needs_user`, con/sin `criteria`, AND/promedio/«cualquiera»): bajan los falsos rechazos (19 % → 0–3 %) pero dejan pasar 64–89 % de las malas. Ninguna gana a `prod` en D3 solo.
- **Votación por mayoría 2 de 3** para verificar: no aporta; el AND estricto da lo mismo.
- **«Reescribilo desde cero, no copies el anterior»** en la razón del rechazo: empeora (55 % → 20 % de comandos válidos).
- **Subir la temperatura del reintento** (generativo, `pending`, 0,2 y 0,3): sin ganancia; el fallo que busca arreglar no ocurre.
- **Una `noul` por herramienta en D2**: empeora (20/22) y es 3 veces más lenta. **La opción `none`** («ninguna herramienta sirve») no es confiable: falsos `none` en casos válidos; el umbral no la separa. [`limitaciones/d3-2b`]
- **Una `noul` por ruta en D1** en lugar de un `choice`: 4 preguntas y 229 ms contra 80 ms, y `locate` cae a 4/6. [`limitaciones/d3-2b`]
- **Cobertura por requisito en D5** (`eval/exp/d5_coverage.ts`, 2026-11-27): los requisitos son la lista inicial de `pending` sobre la solicitud sola (1,7 por caso) y D responde, por cada par requisito–llamada aprobada, `noul` «¿este resultado cumple esta parte?»; cumplido si todo requisito tiene alguna llamada con probabilidad ≥ corte. Contra `prod` (0,75): sobre los 104 casos difíciles de desarrollo mejora (46 → 64 con corte 0,6) pero en el holdout fácil baja de 207 a 158 de 211 (42 falsos «sí»), en los sintéticos de 110 a 90 de 124 (27 falsos «sí») y en las trazas reales queda igual (6 a 7 de 11). Combinada con `prod` (Y con 0,25, O con 0,75) tampoco supera a `prod` en el total. Con requisitos tan gruesos, cualquier llamada de aspecto relacionado cubre el requisito (copiar «cubre» mover; el informe de red «cubre» la hora). No usarla sin una descomposición del pedido más fina.
- **Otros formatos y combinaciones en D5** (`eval/exp/d5_questions.ts`, 2026-11-27: sobre el mismo estado, la `noul` de producción, una `noul` invertida «¿falta algo?», un `score` de 5 niveles y un `choice` todo hecho / falta / hecho distinto, solas y combinadas con mínimo o media): en los datasets de desarrollo (104 casos difíciles) ninguna separa (AUC de 0,17 a 0,49: puntúan más alto lo incompleto que lo cumplido); en los holdouts (211 casos fáciles) `prod` ya acierta 100 % con 0,75 y las demás no lo superan (95 a 97 %); y sobre 19 estados reales de «revisá mi PC» (cumplido: Defender y procesos con hora de inicio) tampoco: lo cumplido puntúa de 0,05 a 0,6 y lo incompleto de 0,05 a 0,76. Reducir el DONE a una línea por llamada (sin el resultado truncado) tampoco ayuda. El límite no está en la pregunta ni en el formato: el 2B no juzga bien un pedido de varias partes con resultados largos. Se arregla con código (cobertura por requisito), no con prompts.
- **Corte más bajo de `cumple` solo para lecturas (D4)** (2026-11-27, 479 casos de `result_verification`, 236 lecturas y 243 escrituras clasificadas como en producción: `isReadOnlyCall` y la política del catálogo; más 47 estados reales): con 0,6 las lecturas dan 42 falsos «sí» y 20 falsos «no»; con 0,5, 48 y 16; con 0,4, 55 y 12; con 0,35, 56 y 3. Los falsos «no» que se evitan están casi todos en los 47 estados reales etiquetados a mano (14 → 7 con 0,4); en las trazas reales nuevas quedan en 3 hasta 0,35 y en los sintéticos los falsos «sí» pasan de 9 a 16 con 0,4 (lecturas de otra carpeta, de otro archivo, listas sin lo pedido). Una regla de código por sección de `system_info` tampoco sirve: hay negativos con la sección correcta y sin lo pedido (el puerto 3000 que no figura, la unidad F: que no está). Es un intercambio entre aceptar una lectura equivocada y rechazar una buena, no una mejora.
- **Otros formatos y combinaciones en D4 (`cumple`)** (`eval/exp/d4_questions.ts`, 2026-11-27: sobre el mismo estado, `has` «¿trae lo que pide el paso?», `missing` invertida, `score` de 5 niveles y `choice` responde / solo en parte / otra cosa, solas y combinadas): el desarrollo de `result_verification` son 112 negativos difíciles contra 12 positivos y el holdout es fácil (`prod` 99,5 %), así que no sirven para medir los falsos rechazos que se ven en tareas reales. Sobre 47 estados reales etiquetados a mano, `prod` a 0,6 rechaza 14 de 34 resultados correctos (la IP local da 0,43). `has` y las medias con `choice` bajan los falsos rechazos (a 4–6) pero suben los falsos «sí» en los negativos difíciles (50 de 112 con `prod`; 60 con `A+B media`); `A+E media` (media de `cumple` y `P(answers_step)`) a 0,6 no empeora ninguno de los tres conjuntos (desarrollo 58,9 % contra 58,1 %, holdout igual, reales 78,7 % contra 63,8 %) pero no arregla la IP (0,44). Quitar el id de la llamada, la ruta, `read ok` y el encabezado de ejecución del estado tampoco ayuda: `prod` baja de 63,8 % a 51,1 % en los reales. Mover el corte es un intercambio entre falsos rechazos y falsos «sí», no una mejora.
- **Preguntas detalladas en D5**: una pregunta mínima ganó (2 falsos «sí» contra 5 con la detallada). [`limitaciones/d3-2b`]
- **Aplicar una regla a todos los pasos** («A copy is not a move.» en todos): sube `cumple` en casos ajenos (−3 de 164). Hay que condicionarla (solo pasos de mover/renombrar). [`limitaciones/d3-2b`]
- **Más texto en el prompt para que «entienda mejor»:** el 2B responde mejor a menos texto y rótulos. Ver 2.2.

### Límites conocidos que los prompts no arreglan
D1 falla casi siempre en «hacé ping a google.com» (la palabra de dominio lo manda a `web`) y cuando el verbo de archivo (crear, mover) pesa más que «en la terminal»; D4/D5 aprueban «copiar» donde se pidió «mover» (0,97–0,99) y rechazan pedidos condicionales completos (0,09–0,19). Eso se arregla con **código** (pre-chequeos, tablas), no con prompts. Ver [`docs/evaluacion/limitaciones/d3-2b.md`].

---

## 5. Checklist antes de dar por buena una variante

- [ ] La hipótesis cabe en una frase y está en la cabecera de la variante.
- [ ] Se validó con `--client=mock --dry-run` (el prompt sale como se esperaba).
- [ ] Se corrió con `prod` en los **mismos** casos (no contra números de otro día).
- [ ] No se usó `--repeat` > 1 (no aporta).
- [ ] Se reportaron mejoras **y regresiones** caso por caso, y los errores caros por separado.
- [ ] Ajuste y validación en datasets distintos; la diferencia supera el ruido (≥ 5–6 casos o prueba pareada).
- [ ] Se comprobó que no cambió un caso ajeno (2.2).
- [ ] Si usa probabilidades como confianza, hay curva acierto-vs-umbral medida (2.4).
- [ ] Lo descartado se anotó en la sección 4 de esta guía con su evidencia.

---

## 7. Dónde está el detalle

| Tema | Documento |
|---|---|
| Cómo correr el eval | [`INSTRUCCIONES.md`](./INSTRUCCIONES.md) |
| Formato de casos, etapas, variantes y resultados | [`REFERENCIA.md`](./REFERENCIA.md), [`README.md`](./README.md) |
| Límites medidos de `d3:2b` por etapa | [`../docs/evaluacion/limitaciones/d3-2b.md`](../docs/evaluacion/limitaciones/d3-2b.md) |
| Preguntas de decisión del motor | [`../docs/evaluacion/analisis/PREGUNTAS_DECISION.md`](../docs/evaluacion/analisis/PREGUNTAS_DECISION.md), [`FRENTE_3_DECISION.md`](../docs/evaluacion/analisis/FRENTE_3_DECISION.md) |
| Modelos sin proyector de visión, `num_ctx`, `keep_alive` | [`../docs/operacion/OLLAMA_MODELOS_TEXTO.md`](../docs/operacion/OLLAMA_MODELOS_TEXTO.md) |
