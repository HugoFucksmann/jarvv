# Visión de JARVIS / ROOT

Documento de intención del proyecto: qué es, para qué existe y hacia dónde se mejora. Describe el **objetivo**, no el estado del código (para eso, ver [`arquitectura/ARCHITECTURE.md`](arquitectura/ARCHITECTURE.md)).

## 1. Qué es ROOT

**ROOT** (*Runtime Orchestrator for Operations & Tasks*) es el agente de JARVIS, con el que el usuario habla desde su PC (interfaz de escritorio) o desde el celular (Telegram).

- **Ejecuta él mismo** tareas sencillas con sus tools: "subir el volumen", "reproducir X en YouTube", "listar los 5 procesos que más RAM consumen".
- **Delega** lo complejo, largo o que exige más inteligencia de la que sus modelos tienen, en un **sub agente**: una herramienta con su propio modelo.

Su diferencial es la **latencia**: se apoya en modelos chicos y rápidos que solo eligen (ruta, herramienta, revisión, cierre), en lugar de un modelo grande que razona en cada paso. Por eso delegar es el último recurso: es más lento y más caro, y ROOT debe resolver solo todo lo que pueda.

## 2. Objetivo

Mejorar ROOT en dos frentes independientes:

- **A. Sub agentes:** cómo se integran.
- **B. ROOT por sí mismo:** más calidad y velocidad en lo que ya resuelve solo, sin depender de los sub agentes.

## 3. Sub agentes

### 3.1 Qué son
Una herramienta más del catálogo, que ROOT elige igual que cualquier otra. Puede ser **propia o externa** (por ejemplo, Claude Code), **local o por API**, y el **modelo lo elige siempre el usuario**. Se usa solo cuando el límite es el modelo de ROOT.

### 3.2 Encaje en la arquitectura
No requiere cambiarla. El motor solo conoce el contrato de herramienta (`ToolProvider`) y un catálogo cerrado; no sabe qué hay detrás. Un sub agente entra como proveedor, con un adaptador fino por agente.

### 3.3 Contrato con ROOT
El sub agente se encarga de todo el trabajo y de validarlo. ROOT lanza, espera y comunica; **no verifica lo que el agente hizo**. El agente devuelve un resultado estructurado (JSON) con un formato fijo, igual para todos los agentes:

- **estado:** terminado, parcial, fallido o necesita algo del usuario;
- **resumen** de lo que hizo;
- **archivos** u otros formatos que corresponda.

Con estado "terminado", el paso se da por aprobado y ROOT avisa al usuario que el agente completó la tarea. Con cualquier otro, sigue la recuperación normal. La calidad del texto o del trabajo del agente es un límite de su modelo, no una responsabilidad de ROOT.

Los controles de ROOT se limitan a lo que pueda comprobar por código (p. ej. que el resultado tenga el formato esperado). Si hace falta algo más, un modelo chico solo sirve como filtro de fallas groseras, nunca como garantía de que el contenido es correcto.

### 3.4 Seguridad
Guard confirma **el lanzamiento** del agente (en qué carpeta trabaja y con qué permisos), no cada acción que haga después. Lo que el agente hace por dentro se rige por sus propios permisos.

### 3.5 Preguntas al usuario
Cuando el agente necesita algo del usuario, la pregunta le llega **tal cual, sin ejecutar ningún modelo de ROOT**, y la respuesta vuelve al agente tal cual. Es el mismo mecanismo con que hoy `run_command` pasa al usuario lo que pide un proceso. ROOT es solo el transporte.

La conversación libre con el agente (estilo chat, corrigiendo a mitad de trabajo) es la evolución natural: el mismo canal, en la etapa 2 (sección 4).

### 3.6 Pedidos mixtos
Si un pedido mezcla trabajo de agente y de ROOT ("buscá en internet y poné música"), la lista de pendientes lo divide: un ítem lo ejecuta el agente y el otro ROOT, cada uno enrutado como siempre.

## 4. Etapas

### Etapa 1 (ahora)
- **Una sola tarea a la vez:** la GPU no da para más.
- **Un solo nivel de sub agentes:** solo ROOT delega; un agente no puede llamar a otro. Evita complejidad.

### Etapa 2: ROOT disponible mientras trabaja una tarea
ROOT pone la tarea a ejecutar y puede **seguir conversando con el usuario** y **intervenir en la tarea**. Sigue siendo una sola tarea: lo que corre en paralelo es la conversación, no varias tareas.

Hoy no es posible: mientras hay una tarea en curso, Telegram responde "Hay una tarea en curso" y a la tarea solo se le puede responder una pregunta, aprobar, dar feedback al plan o cancelar.

**Qué hace falta**

- **Un lugar que decida a quién va cada mensaje.** Mientras una tarea corre, cada mensaje del usuario puede ser algo distinto y hoy nada lo distingue:

  | El usuario escribe… | Va a… |
  |---|---|
  | La respuesta a una pregunta que hizo la tarea | La tarea |
  | Una corrección o comentario ("mejor en otra carpeta") | La tarea; si es un sub agente, se le reenvía a él |
  | Charla o consulta suelta ("¿cómo va?", "¿qué hora es?") | ROOT contesta, sin tocar la tarea |
  | Cancelar | La tarea |
  | Un pedido nuevo | Espera o se avisa que hay una tarea en curso (solo hay una a la vez) |

  Es la pieza central, de complejidad media. Encaja con ROOT: es una decisión rápida con el modelo chico.
- **Intervenir en la tarea.** Los pasos dan puntos naturales para sumar el mensaje del usuario como un dato más. La versión simple es cancelar y relanzar con el hilo anterior.
- **Carga de los modelos locales.** Lo que ROOT conteste mientras la tarea corre compite por la GPU: las consultas de decisión (~50 ms) intercalan bien, las del modelo generativo suben la latencia. Con un sub agente por API no compiten.

**Consecuencia:** delegar a un sub agente deja de bloquear al usuario. Es una tarea que tarda minutos y ROOT sigue libre. La conversación libre con un agente (sección 3.5) es esta misma función.
