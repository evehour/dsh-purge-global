// On-demand drill console loader for community builds.
import React from "react";
import * as ReactDOM from "react-dom";
import { useState, useEffect, useCallback } from "../shared/react.js";
import { apiUrl } from "../api/client.js";

let loaded = null;
let pendingPromise = null;
const pendingUI = [];

function invokeDrillFactory(factory) {
  const req = (id) => {
    if (id === "react") return React;
    if (id === "react-dom") return ReactDOM;
    throw new Error("Unsupported drill dependency: " + id);
  };
  const moduleUrl =
    typeof __PURGE_MODULE_URL__ !== "undefined"
      ? __PURGE_MODULE_URL__
      : undefined;
  return factory(req, moduleUrl);
}

function loadDrillScript(src) {
  return new Promise((resolve, reject) => {
    if (
      typeof window !== "undefined" &&
      typeof window.__dshPurgeDrillFactory === "function"
    ) {
      resolve(window.__dshPurgeDrillFactory);
      return;
    }
    if (typeof document === "undefined" || !document.createElement) {
      reject(new Error("Document unavailable for drill script load"));
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => {
      script.remove();
      const factory =
        typeof window !== "undefined" ? window.__dshPurgeDrillFactory : null;
      if (typeof factory === "function") resolve(factory);
      else reject(new Error("Invalid drill bundle"));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error("Failed to load drill script"));
    };
    (document.head || document.documentElement).appendChild(script);
  });
}

export function loadDrill() {
  if (loaded) return Promise.resolve(loaded);
  if (pendingPromise) return pendingPromise;
  const task = loadDrillScript(apiUrl("/dsh-purge/drill-client.js"))
    .then((factory) => {
      const drill = invokeDrillFactory(factory);
      if (!drill || typeof drill.Panel !== "function")
        throw new Error("Invalid drill bundle");
      loaded = drill;
      while (pendingUI.length) {
        const patch = pendingUI.shift();
        try {
          if (drill.setUI) drill.setUI(patch);
        } catch {
          /* ignore */
        }
      }
      return drill;
    })
    .finally(() => {
      pendingPromise = null;
    });
  pendingPromise = task;
  return task;
}

export function getDrill() {
  return loaded;
}

export function setDrillUI(patch) {
  if (loaded) {
    try {
      if (loaded.setUI) loaded.setUI(patch);
    } catch {
      /* ignore */
    }
    return;
  }
  pendingUI.push(patch);
  loadDrill().catch(() => {});
}

export function useDrillModule(active) {
  const [mod, setMod] = useState(() => loaded);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => {
    setError("");
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!active || loaded) {
      if (loaded && mod !== loaded) setMod(loaded);
      return;
    }
    let alive = true;
    setLoading(true);
    setError("");
    loadDrill()
      .then((drill) => {
        if (!alive) return;
        setMod(drill);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(String((err && err.message) || err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [active, mod, nonce]);

  return { mod, loading, error, reload };
}
