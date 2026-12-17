/** Preguntas de la sesión: continuación, respuesta, enrutado del mensaje y primera consulta. */

import type { ContinuationInput, IsAnswerInput, MessageRouteInput, FirstQueryInput } from "../../contracts.ts";
import type { DecisionInput } from "./decisionShared.ts";

export const SESSION_PROMPTS = {
  /**
   * Hilo: ¿el pedido nuevo continúa la tarea anterior? Una pregunta `noul` con la tarea anterior y el pedido nuevo (texto de la prueba de continuación,
   * medido con el umbral `CONTINUATION_APPROVE`, 28/28 seguimientos y 0/28 falsos). La redacción invertida no sirve («¿se entiende sin la anterior?»).
   */
  buildContinuation(data: ContinuationInput): DecisionInput {
    return {
      state: `Previous request: ${data.previous.request}\nPrevious answer: ${data.previous.answer}\nNew request: ${data.request}`,
      questions: {
        follow: {
          type: "noul",
          instructions: 'Does the new request depend on the previous task: does it refer to it ("it", "that", "the first one", "also", "now") or need its result to be understood?',
        },
      },
    };
  },

  /**
   * Sesión (doc de rediseño 05 §3, fila 3): ¿el mensaje responde la pregunta que la tarea le hizo al usuario? Sin medir todavía: la zona de duda (0,3 a 0,7) pregunta con
   * botones en lugar de adivinar.
   */
  buildIsAnswer(data: IsAnswerInput): DecisionInput {
    return {
      state: `Question asked to the user: ${data.question}\nUser message: ${data.message}`,
      questions: {
        answers: {
          type: "noul",
          instructions: "Is the user message an answer to the question (it gives what was asked, accepts, refuses or says how to go on), and not a different request or a comment?",
        },
      },
    };
  },

  /**
   * Sesión (fila 4): a dónde va un mensaje mientras una tarea trabaja. Cuatro opciones separadas por una señal observable (GUIA §2.3). Sin medir: un margen chico entre las dos
   * más probables pregunta con botones.
   */
  buildMessageRoute(data: MessageRouteInput): DecisionInput {
    const items = data.items.length === 0 ? "(none)" : data.items.map((i) => `- ${i}`).join("\n");
    return {
      state: `Task in progress: ${data.request}\nIts open items:\n${items}\nNew user message: ${data.message}`,
      questions: {
        route: {
          type: "choice",
          instructions: "What is the new user message?",
          criteria: {
            correction: 'It changes or corrects the task in progress: names its request, an item or a path of it, or says "better", "no", "instead", "also".',
            status: 'It asks how the task in progress is going ("how is it going?", "how are you doing?", "are you done?", "what are you doing?").',
            chat: "Greeting, thanks or small talk. Nothing to look up, remember or do.",
            new_request: "It asks for something unrelated to the task in progress: to do something, to look something up or to remember something.",
          },
        },
      },
    };
  },

  /**
   * D0 (primera consulta de la tarea): dos preguntas sobre la solicitud, sin contexto. `kind` ubica la solicitud entre charla, una acción y
   * varias; `multi` lo confirma con un sí/no. Texto todavía sin ajustar contra el dataset del laboratorio.
   */
  buildFirstQuery(data: FirstQueryInput): DecisionInput {
    return {
      state: `Request: ${data.request}`,
      questions: {
        kind: {
          type: "choice",
          instructions: "How much work does this request need from an assistant that can use tools on the computer and the web?",
          criteria: {
            chat: "Greeting, thanks or small talk. Nothing to look up or do.",
            single: "One action is enough: one lookup, one command, one file operation or opening one thing.",
            multi: "Two or more actions, or one action whose result is needed by another (for example search and then save).",
          },
        },
        multi: {
          type: "noul",
          instructions: "Does the request ask for two or more separate actions (for example search and then save, or two different things to find)?",
          // Criterios medidos contra los 69 casos de `eval/datasets/D0` más una tarea real de seis partes: sin ellos esa tarea daba 0,39 (una acción) y con ellos 0,77 (varias); 61/69 contra 59/69, sin casos peores.
          criteria: {
            true: "The request asks for two or more different things to do or find (several items, or steps joined by 'and', 'then' or commas), or one action whose result feeds another action.",
            false: "The request asks for exactly one thing to do or find. Reading or looking something up and then telling the answer is still one action.",
          },
        },
      },
    };
  },
};
