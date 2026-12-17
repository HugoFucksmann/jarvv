# eval-decision — Eval de Decisión con casos reales

Diseño: `C:\Colo\RootAgent\diseno\10-eval-decision.md`.

Mide la **decisión final** de ROOT en cada punto de decisión con el estado real que vio el modelo. Una prueba solo cambia la **receta**: instrucciones, criterios, tipo y cantidad de preguntas, cómo se combinan las respuestas y los umbrales. El estado y las opciones vienen congelados de las trazas.

## Uso

```
npm run evald -- extract                       # trazas de jarvis-traces/ → casos reales nuevos (los ya escritos no se tocan)
npm run evald -- synth                         # entradas de data/*/inputs/ → casos (sintéticos y reales de sesión)
npm run evald -- list                          # casos, etiquetas y recetas por punto
npm run evald -- label                         # UI de etiquetado en http://127.0.0.1:4180
npm run evald -- check --point=route           # valida las recetas sin llamar al modelo
npm run evald -- run --point=route             # prod + todas las recetas del punto, conjunto dev
npm run evald -- run --point=route --recipes=prod,instr_object --split=holdout
npm run evald -- tiers                         # clasifica los casos etiquetados en regresión, difíciles y fallas
npm run evald -- run --point=tool --set=regresion   # ¿la variante rompe algo que prod hacía bien?
npm run evald -- run --point=tool --set=falla       # ¿cuánto mejora donde prod falla?
```

## Conjuntos por dificultad

`tiers` clasifica cada caso etiquetado según cómo le fue a prod:

- **regresion**: prod acierta con margen (0,9 o más a la opción correcta en D1/D2; cada señal a 0,2 o más de su corte en los puntos sí/no). Una variante no debería perder ninguno.
- **dificil**: prod acierta por poco. La columna `margen` del reporte dice si la variante gana seguridad aunque acierte lo mismo.
- **falla**: prod se equivoca. Mide cuánto mejora la variante.

La clasificación queda congelada en `data/tiers/`: correr `tiers` otra vez solo clasifica los casos nuevos o con la etiqueta cambiada. Después de pasar una variante a ROOT, `tiers --refresh --from=<receta>` reclasifica todo con las respuestas de esa receta. Con `--set`, `run` usa por defecto todos los casos en regresión y solo dev en difíciles y fallas: se ajusta mirando dev y se confirma con `--split=holdout`.

`run` escribe el reporte en `results/` (aciertos, errores, dudas y costo por receta; acierto y precisión por opción; confusión; casos que cambian contra prod; mejor umbral de cada señal). Opciones: `--source=real|synthetic|all` (por defecto, los dos), `--split=dev|holdout|all`, `--proposals` (cuenta las etiquetas propuestas sin confirmar: solo para probar el circuito, favorecen a prod), `--model=`, `--url=`.

## Puntos

`first_query` (D0), `continuation`, `route` (D1), `tool` (D2), `tool_switch` (R2: sin las herramientas que fallaron, ¿la elegida alcanza o se cambia de ruta?), `review` (D3), `verify` (D4), `completion` (D5), `coverage`, `item_kind` (tipo de cada ítem del plan), `read_relevance` (qué lecturas ve el paso), `dependency` (¿un ítem cae con el que falló?) e `is_answer` (¿el mensaje responde la pregunta abierta?).

- En `item_kind`, `read_relevance` y `dependency` la consulta trae una pregunta por elemento y ROOT decide cada una por separado: cada pregunta es un caso, con la clave renombrada a `kind`, `relevant` o `needs`.
- `tool_switch` es la misma consulta de D2 cuando ROOT ya sacó herramientas (`flags.excluded`); su señal es la probabilidad de la elegida.
- `review` decide con `review_sensitive`: con el modo automático toda escritura que llega a D3 es amarilla, así que el umbral de `review` (0,6) no se aplica nunca. Una escritura reversible (`flags.reversible`) se aprueba en la zona de duda; la traza no guarda `undo`, así que se infiere (en la duda, si corrió era reversible; fuera de ella, herramienta con diario y rutas en la carpeta del usuario).
- `is_answer` es de la sesión y no queda en ninguna traza: sus casos reales están como entradas en `data/real/inputs/` (pregunta y mensaje reales). El contrato de cada uno (opciones, señales, zonas, costo de cada error) está en `points.ts`; zonas y costos se leen de `src/core/decisionPoints.ts`, y los tests atan la forma de decidir a la del motor.

## Escribir una receta

Un archivo `recipes/<punto>/<nombre>.ts` con `export default` un `Recipe` (`types.ts`):

- `questions(c)`: las preguntas, todas en una consulta con `c.state`. Para cambiar solo textos: `withInstructions(c, key, texto)` y `withCriteria(c, key, { opción: texto })` (conserva la marca de «falló»). Para otro tipo de pregunta, armarlas con `noulQ(...)` o a mano.
- `combine(a, c)`: opcional. Convierte las respuestas en las señales del punto (`POINTS[p].signals(c)`), cada una entre 0 y 1. Sin `combine`, la receta tiene que conservar las preguntas de producción (mismas claves, tipos y opciones). Ayudas: `noul`, `probs`, `normalize`, `combine.mean/product/min/max/cascade`.
- `zones`: opcional. Cambia `accept`, `reject` o `inBand` de una señal.

### Resumen de todas las etapas

```
npm run evald -- summary
npm run evald -- summary --point=route,tool --folder=real,GH --split=holdout
```

Corre todas las recetas de cada etapa sobre los casos etiquetados y muestra, por etapa, prod y la mejor variante. Las columnas son el acierto total, en dev, en holdout y en cada carpeta de datos. La mejor se elige por **dev**; holdout la confirma. Si ninguna supera a prod en dev, la fila lo dice. En consola sale la tabla corta; `results/<fecha>_summary.md` trae además todas las variantes de cada etapa. Las respuestas salen de la caché, así que repetirlo es rápido.

### Carpetas de datos extra

Cualquier carpeta nueva en `data/real/` o `data/synthetic/` que no se llame `dev`, `holdout` ni `inputs` es una colección aparte (por ejemplo `synthetic/GH`):

1. Poné las entradas en `data/synthetic/<NOMBRE>/<etapa>.jsonl`, con el mismo formato que `inputs/` (`id`, `split`, `label`, `note`, `input`).
2. `npm run evald -- synth --folder=<NOMBRE>` arma los casos en `<NOMBRE>/dev/` y `<NOMBRE>/holdout/`. Las filas inválidas se saltean y se avisan.
3. `npm run evald -- tiers` les asigna conjunto.

Desde ahí aparece sola como columna en `summary`, y `run --folder=<NOMBRE>` filtra por ella.

### Tipos de variante (ejemplos en `recipes/`, tres por etapa)

Una variante no es solo otro prompt. Cada archivo de ejemplo dice su tipo en la primera línea:

| Tipo | Qué cambia | Ejemplos |
|---|---|---|
| Texto: instrucción | La pregunta, con las mismas claves y opciones | `route/instr_object`, `tool/instr_append`, `continuation/instr_ref`, `completion/instr_parts`, `verify/instr_cumple` |
| Texto: criterios | La descripción de una o varias opciones, o agregar criterios a un sí/no | `route/crit_read`, `tool/crit_history`, `review/crit_exact`, `item_kind/crit_write`, `coverage/crit_each`, `dependency/crit_pointless`, `is_answer/crit_refuse` |
| Texto, en una pregunta por elemento | La última línea, conservando el ítem o la lectura (`withLastLine`, `dataOf`) | `read_relevance/instr_help` |
| Umbral: corte | `accept` / `reject` de una señal; no vuelve a consultar al modelo | `continuation/cut_05`, `coverage/cut_09`, `review/cut_075`, `item_kind/cut_07`, `tool_switch/cut_09` |
| Umbral: zona de duda | El ancho de la duda o qué se hace en ella (`inBand`) | `is_answer/band_narrow`, `completion/no_escalate`, `verify/cut_cumple` |
| Tipo de pregunta | De opciones a una sí/no por opción, de sí/no a opciones, a una escala, o la pregunta invertida | `route/noul_each`, `tool/noul_each`, `is_answer/choice_kind`, `completion/score_parts`, `coverage/ask_missing`, `item_kind/noul_act`, `tool_switch/fit_only` |
| Más preguntas combinadas | Una pregunta extra y una regla para juntarlas: promedio, máximo, mínimo o producto (veto) | `first_query/multi_two` (promedio), `verify/cumple_mean`, `dependency/fail_mean`, `continuation/ref_max` (máximo), `read_relevance/target_max`, `tool_switch/fit_gate` (mínimo), `review/grounded_veto` (producto) |

Son ejemplos de cómo se escribe cada tipo, no variantes ajustadas: miden contra prod, pero no se pasaron por holdout.

`check` rechaza la receta si falta una señal, si una señal sale de 0–1, si una pregunta está mal formada o si una zona es inválida. Ejemplos en `recipes/route/`.

## Archivos

- `data/real/dev/`, `data/real/holdout/`: casos reales, uno por consulta de ROOT (`extract`). El holdout es fijo por tarea (todas las consultas de una tarea caen del mismo lado).
- `data/real/inputs/`: consultas reales que no quedan en una traza (la sesión), como entradas.
- `data/synthetic/inputs/<punto>.jsonl`: casos sintéticos como entrada + etiqueta (`{ id, split, label, accept?, note?, input }`). `synth` arma el estado y las preguntas con el constructor de ROOT (`DECISION_PROMPTS.build*`) y escribe `data/synthetic/dev/` y `data/synthetic/holdout/`; si cambia un prompt, `synth` los regenera. Para agregar uno, una línea en el archivo de entradas.
- `data/labels/<punto>.jsonl`: etiquetas de reales y sintéticos; rige la última línea de cada caso.
- `data/tiers/<punto>.jsonl`: conjunto por dificultad, congelado.
- `cache/`, `results/`: caché de respuestas por modelo y reportes (ignorados por git).

## Pendiente

- `item_kind`, `read_relevance` y `dependency`: el dato de cada elemento viaja en la instrucción de la pregunta; para cambiar la instrucción, una receta tiene que conservarlo.
- `dependency` no tiene casos reales: ninguna tarea llegó a abandonar un ítem. `message_route` (sesión) todavía no está.
- D4 no sabe si la llamada era una acción sin poscondición: decide como el caso común.
