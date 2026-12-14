# eval-decision — Eval de Decisión con casos reales

Diseño: `C:\Colo\RootAgent\diseno\10-eval-decision.md`.

Mide la **decisión final** de ROOT en cada punto de decisión con el estado real que vio el modelo. Una prueba solo cambia la **receta**: instrucciones, criterios, tipo y cantidad de preguntas, cómo se combinan las respuestas y los umbrales. El estado y las opciones vienen congelados de las trazas.

## Uso

```
npm run evald -- extract                       # trazas de jarvis-traces/ → casos nuevos (los ya escritos no se tocan)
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

`run` escribe el reporte en `results/` (aciertos, errores, dudas y costo por receta; acierto y precisión por opción; confusión; casos que cambian contra prod; mejor umbral de cada señal). Opciones: `--split=dev|holdout|all`, `--proposals` (cuenta las etiquetas propuestas sin confirmar: solo para probar el circuito, favorecen a prod), `--model=`, `--url=`.

## Puntos

`first_query` (D0), `continuation`, `route` (D1), `tool` (D2), `review` (D3), `verify` (D4), `completion` (D5), `coverage`, `item_kind` (tipo de cada ítem del plan) y `read_relevance` (qué lecturas ve el paso). En los dos últimos la consulta trae una pregunta por ítem o por lectura y ROOT decide cada una por separado: cada pregunta es un caso, con la clave renombrada a `kind` o `relevant`. El contrato de cada uno (opciones, señales, zonas, costo de cada error) está en `points.ts`; zonas y costos se leen de `src/core/decisionPoints.ts`, y los tests atan la forma de decidir a la del motor.

## Escribir una receta

Un archivo `recipes/<punto>/<nombre>.ts` con `export default` un `Recipe` (`types.ts`):

- `questions(c)`: las preguntas, todas en una consulta con `c.state`. Para cambiar solo textos: `withInstructions(c, key, texto)` y `withCriteria(c, key, { opción: texto })` (conserva la marca de «falló»). Para otro tipo de pregunta, armarlas con `noulQ(...)` o a mano.
- `combine(a, c)`: opcional. Convierte las respuestas en las señales del punto (`POINTS[p].signals(c)`), cada una entre 0 y 1. Sin `combine`, la receta tiene que conservar las preguntas de producción (mismas claves, tipos y opciones). Ayudas: `noul`, `probs`, `normalize`, `combine.mean/product/min/max/cascade`.
- `zones`: opcional. Cambia `accept`, `reject` o `inBand` de una señal.

`check` rechaza la receta si falta una señal, si una señal sale de 0–1, si una pregunta está mal formada o si una zona es inválida. Ejemplos en `recipes/route/`.

## Archivos

- `data/cases/<punto>.jsonl`: casos (se versionan, como las trazas).
- `data/labels/<punto>.jsonl`: etiquetas; rige la última línea de cada caso.
- `cache/`, `results/`: caché de respuestas por modelo y reportes (ignorados por git).

## Pendiente

- `item_kind` y `reads`: el dato de cada ítem viaja en la instrucción de la pregunta; hace falta separarlo para que una receta pueda cambiar la instrucción.
- Puntos de sesión (`message_route`, `is_answer`): no quedan en las trazas.
- D3 no sabe si la llamada era sensible o reversible, y D4 no sabe si era una acción sin poscondición: decide como el caso común.
