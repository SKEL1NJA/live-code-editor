import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { useEffect, useRef } from "react";
import type { Awareness } from "y-protocols/awareness";
import { yCollab } from "y-codemirror.next";
import type * as Y from "yjs";
import type { Language } from "@live-code-editor/shared";

async function loadLanguageExtension(language: Language): Promise<Extension> {
  switch (language) {
    case "cpp": {
      const mod = await import("@codemirror/lang-cpp");
      return mod.cpp();
    }
    case "java": {
      const mod = await import("@codemirror/lang-java");
      return mod.java();
    }
    case "javascript": {
      const mod = await import("@codemirror/lang-javascript");
      return mod.javascript();
    }
    case "python": {
      const mod = await import("@codemirror/lang-python");
      return mod.python();
    }
  }
}

const layoutTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "14px" },
  ".cm-scroller": {
    fontFamily:
      'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    overflow: "auto",
  },
});

export interface LineJumpTarget {
  line: number;
  nonce: number;
}

interface CodeEditorProps {
  ytext: Y.Text;
  awareness: Awareness;
  language: Language;
  readOnly: boolean;
  dark: boolean;
  jumpTarget?: LineJumpTarget | null;
}

export function CodeEditor({
  ytext,
  awareness,
  language,
  readOnly,
  dark,
  jumpTarget,
}: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) {
      return;
    }

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: ytext.toString(),
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          indentOnInput(),
          bracketMatching(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          keymap.of([...defaultKeymap, indentWithTab]),
          languageCompartmentRef.current.of([]),
          themeCompartmentRef.current.of(dark ? oneDark : []),
          layoutTheme,
          readOnlyCompartmentRef.current.of(EditorState.readOnly.of(readOnly)),
          yCollab(ytext, awareness),
        ],
      }),
    });

    viewRef.current = view;

    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // Theme, language, and readOnly updates reconfigure compartments below without remounting EditorView
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ytext, awareness]);

  useEffect(() => {
    let cancelled = false;
    void loadLanguageExtension(language).then((ext) => {
      if (!cancelled && viewRef.current) {
        viewRef.current.dispatch({
          effects: languageCompartmentRef.current.reconfigure(ext),
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [language]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompartmentRef.current.reconfigure(dark ? oneDark : []),
    });
  }, [dark]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure(
        EditorState.readOnly.of(readOnly)
      ),
    });
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpTarget) {
      return;
    }
    const totalLines = view.state.doc.lines;
    if (totalLines < 1) {
      return;
    }
    const clampedLine = Math.min(Math.max(1, jumpTarget.line), totalLines);
    const lineInfo = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    view.focus();
  }, [jumpTarget]);

  return (
    <div
      ref={containerRef}
      data-testid="code-editor"
      aria-label="Code editor"
      className="h-full min-h-0 overflow-hidden"
    />
  );
}

export default CodeEditor;
