"use client";

import { useEffect, useRef, useState } from "react";

/** Follows the desktop: the theme lives as the "dark" class on <html>. */
function getMonacoTheme() {
  if (typeof document === "undefined") return "vs";
  return document.documentElement.classList.contains("dark") ? "vs-dark" : "vs";
}

const MONACO_CDN_BASE =
  "https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.52.2/min";

type MonacoSubscription = { dispose: () => void };
type MonacoModel = { dispose: () => void };
type MonacoEditorInstance = {
  onDidChangeModelContent: (listener: () => void) => MonacoSubscription;
  addCommand: (keybinding: number, handler: () => void) => string | null;
  getValue: () => string;
  layout: () => void;
  getModel: () => MonacoModel | null;
  dispose: () => void;
  __changeSub?: MonacoSubscription;
};
type MonacoNamespace = {
  editor: {
    createModel: (value: string, language: string) => MonacoModel;
    create: (
      container: HTMLElement,
      options: Record<string, unknown>,
    ) => MonacoEditorInstance;
    setTheme: (theme: string) => void;
  };
};
type MonacoRequire = {
  config: (config: { paths: { vs: string } }) => void;
  (deps: string[], onLoad: () => void, onError: (error: unknown) => void): void;
};

let monacoLoaderPromise: Promise<MonacoNamespace> | null = null;

function loadMonacoFromCdn(): Promise<MonacoNamespace> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Monaco can only load in the browser"));
  }

  const win = window as typeof window & {
    monaco?: MonacoNamespace;
    require?: MonacoRequire;
  };
  if (win.monaco?.editor) return Promise.resolve(win.monaco);
  if (monacoLoaderPromise) return monacoLoaderPromise;

  monacoLoaderPromise = new Promise((resolve, reject) => {
    const fail = (err: unknown) => {
      monacoLoaderPromise = null;
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const boot = () => {
      const monacoRequire = win.require;
      if (!monacoRequire) {
        fail(new Error("Monaco loader is unavailable"));
        return;
      }
      monacoRequire.config({ paths: { vs: `${MONACO_CDN_BASE}/vs` } });
      monacoRequire(
        ["vs/editor/editor.main"],
        () => {
          if (!win.monaco) {
            fail(new Error("Monaco editor did not initialize"));
            return;
          }
          resolve(win.monaco);
        },
        fail,
      );
    };

    const existingRequire = win.require as MonacoRequire | undefined;
    if (existingRequire) {
      boot();
      return;
    }

    const existing = document.getElementById(
      "monaco-loader-script",
    ) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener("load", boot, { once: true });
      existing.addEventListener(
        "error",
        () => fail(new Error("Failed to load Monaco loader script")),
        { once: true },
      );
      return;
    }

    const script = document.createElement("script");
    script.id = "monaco-loader-script";
    script.src = `${MONACO_CDN_BASE}/vs/loader.min.js`;
    script.async = true;
    script.onload = boot;
    script.onerror = () => fail(new Error("Failed to load Monaco loader script"));
    document.body.appendChild(script);
  });

  return monacoLoaderPromise;
}

export function MonacoEditorPane({
  language,
  value,
  onChange,
  onSave,
}: {
  language: string;
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const [fallbackMode, setFallbackMode] = useState(false);
  // Monaco comes from a CDN on first use; it can take a few seconds.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    let mounted = true;
    let editor: MonacoEditorInstance | undefined;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;

    loadMonacoFromCdn()
      .then((monaco) => {
        if (!mounted || !containerRef.current) return;
        const model = monaco.editor.createModel(value, language);
        const currentEditor = monaco.editor.create(containerRef.current, {
          model,
          theme: getMonacoTheme(),
          minimap: { enabled: false },
          // No overview ruler: with the minimap off it only drew a stray cursor tick and a border line.
          overviewRulerLanes: 0,
          hideCursorInOverviewRuler: true,
          overviewRulerBorder: false,
          automaticLayout: true,
          fontSize: 13.5,
          lineHeight: 24,
          fontFamily: "'JetBrains Mono', ui-monospace, monospace",
          scrollBeyondLastLine: false,
          roundedSelection: false,
          padding: { top: 12, bottom: 12 },
        });
        editor = currentEditor;

        const changeSub = currentEditor.onDidChangeModelContent(() => {
          onChangeRef.current(currentEditor.getValue());
        });

        // KeyMod.CtrlCmd | KeyCode.KeyS = 2048 | 49 = 2097 (platform-aware Cmd/Ctrl+S)
        currentEditor.addCommand(2097, () => {
          onSaveRef.current?.();
        });

        if (typeof ResizeObserver !== "undefined" && containerRef.current) {
          resizeObserver = new ResizeObserver(() => {
            currentEditor.layout();
          });
          resizeObserver.observe(containerRef.current);
        }

        themeObserver = new MutationObserver(() => {
          monaco.editor.setTheme(getMonacoTheme());
        });
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class"],
        });

        currentEditor.__changeSub = changeSub;
        setReady(true);
      })
      .catch(() => {
        if (mounted) setFallbackMode(true);
      });

    return () => {
      mounted = false;
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      if (editor?.__changeSub) editor.__changeSub.dispose();
      const model = editor?.getModel?.();
      if (model) model.dispose();
      if (editor?.dispose) editor.dispose();
    };
    // Monaco model is initialized once per language to avoid recreating editor per keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  if (fallbackMode) {
    return (
      <div className="flex h-full flex-col">
        <div className="border-b border-line bg-warn-soft px-4 py-2 text-[13px] font-semibold text-warn-ink">
          The full editor did not load, so this is a plain one.
        </div>
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-full w-full resize-none border-0 bg-surface p-4 font-mono text-[13.5px] leading-6 text-fg outline-none"
          spellCheck={false}
        />
      </div>
    );
  }

  return (
    <div className="relative h-full w-full bg-surface">
      {ready ? null : (
        <span className="absolute inset-0 flex items-center justify-center text-sm font-semibold text-fg-3">
          Loading the editor…
        </span>
      )}
      <div ref={containerRef} className="h-full w-full" />
    </div>
  );
}
