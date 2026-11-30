/**
 * Carpetas conocidas redirigidas (OneDrive): el modelo arma la ruta estándar (`C:\Users\<usuario>\Documents\x`) y el código la pasa a la real. Solo Windows, solo argumentos de ruta.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { UserEnvironment } from "../src/core/environment.ts";
import { redirectKnownFolders, redirectedFolders } from "../src/core/tools/filePaths.ts";

const HOME = "C:\\Users\\hugof";

/** Escritorio y Documentos en OneDrive (nombres en español); Descargas en su lugar estándar. */
const ONEDRIVE: UserEnvironment = {
  platform: "windows",
  home: HOME,
  desktop: `${HOME}\\OneDrive\\Escritorio`,
  documents: `${HOME}\\OneDrive\\Documentos`,
  downloads: `${HOME}\\Downloads`,
};

const STANDARD: UserEnvironment = { platform: "windows", home: HOME, desktop: `${HOME}\\Desktop`, documents: `${HOME}\\Documents`, downloads: `${HOME}\\Downloads` };

test("redirectedFolders: solo las carpetas que NO están en su lugar estándar; vacío fuera de Windows o sin redirección", () => {
  assert.deepEqual(redirectedFolders(ONEDRIVE), [
    { standard: `${HOME}\\Desktop`, real: `${HOME}\\OneDrive\\Escritorio` },
    { standard: `${HOME}\\Documents`, real: `${HOME}\\OneDrive\\Documentos` },
  ]);
  assert.deepEqual(redirectedFolders(STANDARD), []);
  assert.deepEqual(redirectedFolders({ ...ONEDRIVE, platform: "linux" }), []);
  assert.deepEqual(redirectedFolders({ platform: "windows", home: HOME }), [], "sin carpetas consultadas no hay con qué comparar");
  assert.deepEqual(redirectedFolders({ ...STANDARD, documents: `${HOME.toLowerCase()}/documents/` }), [], "mayúsculas, barras y separador final no cuentan como redirección");
});

test("la ubicación estándar de una carpeta redirigida pasa a la real, con la subruta intacta (también con / y en cualquier mayúscula)", () => {
  const out = redirectKnownFolders({ path: `${HOME}\\Documents\\Facturas\\abril.pdf` }, ONEDRIVE);
  assert.equal(out.path, `${HOME}\\OneDrive\\Documentos\\Facturas\\abril.pdf`);
  assert.equal(redirectKnownFolders({ path: "c:/users/HUGOF/documents/Facturas/Abril.PDF" }, ONEDRIVE).path, `${HOME}\\OneDrive\\Documentos\\Facturas\\Abril.PDF`, "la subruta conserva sus mayúsculas");
  assert.equal(redirectKnownFolders({ path: `${HOME}\\Desktop` }, ONEDRIVE).path, `${HOME}\\OneDrive\\Escritorio`, "la carpeta sola");
  assert.equal(redirectKnownFolders({ path: `${HOME}\\Documents\\` }, ONEDRIVE).path, `${HOME}\\OneDrive\\Documentos`, "con separador final");
});

test("también las formas con la carpeta personal: ~, $env:USERPROFILE y %USERPROFILE%", () => {
  for (const home of ["~", "$env:USERPROFILE", "%USERPROFILE%", "$HOME"]) {
    assert.equal(redirectKnownFolders({ path: `${home}\\Documents\\x.txt` }, ONEDRIVE).path, `${HOME}\\OneDrive\\Documentos\\x.txt`, home);
  }
  assert.equal(redirectKnownFolders({ path: "~/Desktop/nota.md" }, ONEDRIVE).path, `${HOME}\\OneDrive\\Escritorio\\nota.md`);
});

test("no toca lo que no es la ubicación estándar de una carpeta redirigida", () => {
  const args = {
    a: `${HOME}\\Downloads\\x.zip`, // no está redirigida
    path: `${HOME}\\Documentsx\\y.txt`, // otro nombre que empieza igual
    source: `${HOME}\\OneDrive\\Documentos\\ya-real.txt`, // ya es la real
    destination: "D:\\Respaldo\\Documents\\z.txt", // otra unidad
    dir: `${HOME}\\Pictures`, // carpeta sin redirección conocida
    content: `${HOME}\\Documents\\x.txt`, // un texto, no una ruta
    command: `Get-ChildItem ${HOME}\\Documents`, // el texto de un comando no se toca
  };
  assert.deepEqual(redirectKnownFolders(args, ONEDRIVE), args);
});

test("rutas en cwd, listas (sources, paths) y pares de items", () => {
  const out = redirectKnownFolders(
    {
      cwd: `${HOME}\\Documents\\proyecto`,
      sources: [`${HOME}\\Documents\\a.txt`, `${HOME}\\Downloads\\b.txt`],
      paths: [`${HOME}\\Desktop\\c.txt`],
      items: [{ source: `${HOME}\\Downloads\\d.txt`, destination: `${HOME}\\Documents\\d.txt` }],
    },
    ONEDRIVE,
  );
  assert.equal(out.cwd, `${HOME}\\OneDrive\\Documentos\\proyecto`);
  assert.deepEqual(out.sources, [`${HOME}\\OneDrive\\Documentos\\a.txt`, `${HOME}\\Downloads\\b.txt`]);
  assert.deepEqual(out.paths, [`${HOME}\\OneDrive\\Escritorio\\c.txt`]);
  assert.deepEqual(out.items, [{ source: `${HOME}\\Downloads\\d.txt`, destination: `${HOME}\\OneDrive\\Documentos\\d.txt` }]);
});

test("lo que el usuario escribió tal cual manda: si el pedido nombra la ruta estándar, esa carpeta no se redirige (las otras sí)", () => {
  const userText = `Copiá ${HOME}\\Documents\\viejo.txt al escritorio`;
  const out = redirectKnownFolders({ source: `${HOME}\\Documents\\viejo.txt`, destination: `${HOME}\\Desktop\\viejo.txt` }, ONEDRIVE, userText);
  assert.equal(out.source, `${HOME}\\Documents\\viejo.txt`, "la ruta que escribió el usuario queda");
  assert.equal(out.destination, `${HOME}\\OneDrive\\Escritorio\\viejo.txt`, "la otra carpeta sí se redirige");
  assert.equal(redirectKnownFolders({ source: `${HOME}\\Documents\\viejo.txt` }, ONEDRIVE, "Copiá viejo.txt de Documentos").source, `${HOME}\\OneDrive\\Documentos\\viejo.txt`, "«Documentos» a secas no es una ruta");
});

test("sin redirección, fuera de Windows o sin nada que cambiar: devuelve el mismo objeto", () => {
  const args = { path: `${HOME}\\Documents\\x.txt` };
  assert.equal(redirectKnownFolders(args, STANDARD), args);
  assert.equal(redirectKnownFolders(args, { ...ONEDRIVE, platform: "linux" }), args);
  const other = { path: "D:\\x.txt" };
  assert.equal(redirectKnownFolders(other, ONEDRIVE), other);
});
