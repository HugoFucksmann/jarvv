/**
 * Obtiene la etiqueta amigable para la interfaz de usuario a partir del destino funcional.
 */
export function getRouteLabel(route?: string | null): string {
  switch (route) {
    case "files_read":
      return "Lectura de archivos";
    case "files_write":
      return "Escritura de archivos";
    case "multimedia":
      return "Multimedia";
    // `system` es la ruta anterior (hoy forma parte de `terminal`): las trazas viejas la conservan.
    case "system":
    case "terminal":
      return "Terminal";
    case "web":
      return "Web";
    default:
      return route || "General";
  }
}
