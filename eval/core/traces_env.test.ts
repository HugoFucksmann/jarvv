/** El conversor de trazas a casos entiende el entorno nuevo (solo `user`) y el viejo (las cuatro rutas). */

import assert from "node:assert/strict";
import { test } from "node:test";

import { environmentOf } from "./traces.ts";

test("entorno nuevo: de `user` salen el home y las carpetas estándar de ese usuario", () => {
  assert.deepEqual(environmentOf({ user: "hugof" }), {
    home: "C:\\Users\\hugof",
    desktop: "C:\\Users\\hugof\\Desktop",
    documents: "C:\\Users\\hugof\\Documents",
    downloads: "C:\\Users\\hugof\\Downloads",
  });
});

test("entorno viejo: con `home` se usa tal cual; sin `home` ni `user` no hay entorno", () => {
  const old = { home: "D:\\Perfil", desktop: "D:\\Perfil\\Escritorio" };
  assert.equal(environmentOf(old), old);
  assert.equal(environmentOf({ user: "  " }), undefined);
  assert.equal(environmentOf({}), undefined);
});
