/** Borrador de la configuración: carga, edición, validez de los campos y guardado. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConfigPatch, JarvisConfig } from "../../types/api.ts";
import { jarvisApi } from "../../services/jarvisApi.ts";

const SAVED_FEEDBACK_MS = 600;

interface ConfigDraftOptions {
  readonly onConfigSaved: () => void;
  /** Se llama poco después de guardar, para cerrar el diálogo. */
  readonly onClose: () => void;
}

export function useConfigDraft({ onConfigSaved, onClose }: ConfigDraftOptions) {
  const [initialConfig, setInitialConfig] = useState<JarvisConfig | null>(null);
  const [config, setConfig] = useState<JarvisConfig | null>(null);
  const [invalidFields, setInvalidFields] = useState<Record<string, boolean>>({});

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const loadConfig = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const backendCfg = await jarvisApi.getConfig();
      if (backendCfg && typeof backendCfg === "object") {
        setInitialConfig(backendCfg);
        setConfig(backendCfg);
        setInvalidFields({});
      } else {
        setError("El servidor devolvió una configuración inválida.");
      }
    } catch (err) {
      console.warn("Failed to load config from backend:", err);
      setError("No se pudo cargar la configuración del servidor.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
    return () => clearTimeout(closeTimerRef.current);
  }, [loadConfig]);

  const update = useCallback((patch: Partial<JarvisConfig>) => {
    setSaved(false);
    setConfig((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const updateAllowedDirs = useCallback((allowedDirectories: string[]) => {
    setSaved(false);
    setConfig((prev) =>
      prev
        ? {
            ...prev,
            allowedDirectories,
          }
        : prev
    );
  }, []);

  const handleValidityChange = useCallback((id: string, isValid: boolean) => {
    setInvalidFields((prev) => {
      const currentlyInvalid = Boolean(prev[id]);
      if (isValid && !currentlyInvalid) return prev;
      if (!isValid && currentlyInvalid) return prev;
      const next = { ...prev };
      if (isValid) {
        delete next[id];
      } else {
        next[id] = true;
      }
      return next;
    });
  }, []);

  const handleDiscard = () => {
    if (!initialConfig) return;
    setConfig(initialConfig);
    setInvalidFields({});
    setError(null);
    setSaved(false);
  };

  const isDirty = useMemo(() => {
    if (!config || !initialConfig) return false;
    return JSON.stringify(config) !== JSON.stringify(initialConfig);
  }, [config, initialConfig]);

  const hasInvalidFields = Object.keys(invalidFields).length > 0;

  const save = async () => {
    if (!config || hasInvalidFields || !isDirty || isSaving) return;
    setIsSaving(true);
    setError(null);

    try {
      const {
        refsDir: _refsDir,
        traceDir: _traceDir,
        freeSearchMcp: _freeSearchMcp,
        toolTimeoutsMs: _toolTimeoutsMs,
        modelTimeoutsMs: _modelTimeoutsMs,
        sseKeepAliveMs: _sseKeepAliveMs,
        shutdownDrainMs: _shutdownDrainMs,
        ...editable
      } = config;
      const patch: ConfigPatch = editable;
      const updated = await jarvisApi.updateConfig(patch);
      setInitialConfig(updated);
      setConfig(updated);
      setInvalidFields({});
      setSaved(true);
      onConfigSaved();
      closeTimerRef.current = setTimeout(onClose, SAVED_FEEDBACK_MS);
    } catch (err) {
      console.error("Error saving config:", err);
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Error al guardar la configuración en el servidor."
      );
    } finally {
      setIsSaving(false);
    }
  };

  return {
    config,
    isLoading,
    isSaving,
    saved,
    error,
    isDirty,
    invalidFields,
    hasInvalidFields,
    update,
    updateAllowedDirs,
    handleValidityChange,
    handleDiscard,
    loadConfig,
    save,
  };
}
