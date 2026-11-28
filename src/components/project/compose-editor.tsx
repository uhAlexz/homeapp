"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import CodeMirror, {
  Decoration,
  EditorView,
  StateEffect,
  StateField,
  type DecorationSet,
  type Extension,
} from "@uiw/react-codemirror";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { tags as t } from "@lezer/highlight";
import { Check, Warning } from "@/components/icons";
import { parseCompose, type ComposeServiceInfo } from "@/lib/compose/parse";
import { cn } from "@/lib/utils";

/**
 * Compose file editor (CodeMirror 6 + YAML) in the black/white Dokploy look.
 *
 * - `validation` accepts the server's `ComposeValidation` (`{ ok, error? }` from
 *   src/lib/stacks/service.ts) or a list (`{ ok, errors: [...] }`). Issues with a `line` get a
 *   red gutter marker, an underlined range and a tinted line; the summary under the editor lists
 *   every issue with its hint and a "Line N" button that jumps there.
 * - `useComposeValidation(text)` runs the same pure parser the server uses (src/lib/compose/parse.ts)
 *   in the browser, debounced, for live feedback before saving.
 *
 * @example
 * const live = useComposeValidation(text);
 * <ComposeEditor value={text} onChange={setText} validation={serverError ?? live} height="24rem" />
 */

export interface ComposeIssue {
  message: string;
  hint?: string;
  code?: string;
  /** 1-based line. */
  line?: number;
  /** 1-based column. */
  column?: number;
}

export interface ComposeEditorValidation {
  ok: boolean;
  /** Single error (server `ComposeValidation`). */
  error?: ComposeIssue | null;
  /** Several errors. Merged with `error`. */
  errors?: readonly ComposeIssue[] | null;
}

export interface ComposeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  validation?: ComposeEditorValidation | null;
  /** CSS height of the editor area, e.g. "24rem" or "60vh". Default "22rem". */
  height?: string;
  /** Show the issues / "No problems found" line under the editor (default true when `validation` is set). */
  summary?: boolean;
  /** Accessible name of the editing area. */
  ariaLabel?: string;
  /** Id for the editing area (link a <Label htmlFor> to it). */
  id?: string;
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
  "data-testid"?: string;
}

/** Flatten a validation result into a list of issues (empty when ok). */
export function composeIssues(v: ComposeEditorValidation | null | undefined): ComposeIssue[] {
  if (!v || v.ok) return [];
  const list = [...(v.error ? [v.error] : []), ...(v.errors ?? [])];
  return list.length > 0 ? list : [{ message: "The compose file is not valid." }];
}

/** Best effort: pull "line N" out of an error message (server errors embed it in the text). */
export function lineFromMessage(message: string): number | undefined {
  const m = /\bline (\d+)/i.exec(message);
  return m ? Number(m[1]) : undefined;
}

// ---------------------------------------------------------------------------
// Live validation (client-side, same parser as the server)
// ---------------------------------------------------------------------------

export interface LiveComposeValidation extends ComposeEditorValidation {
  services: ComposeServiceInfo[];
  /** True while the debounced check hasn't caught up with the latest text. */
  checking: boolean;
}

function validateNow(text: string, env?: Record<string, string>): Omit<LiveComposeValidation, "checking"> {
  const res = parseCompose(text, { env: env ?? {} });
  if (res.ok) return { ok: true, error: null, services: res.model.services };
  return { ok: false, error: res.error, services: [] };
}

/** Debounced in-browser compose validation for live feedback. */
export function useComposeValidation(
  text: string,
  opts: { delay?: number; env?: Record<string, string>; enabled?: boolean } = {},
): LiveComposeValidation {
  const { delay = 300, env, enabled = true } = opts;
  const envKey = env ? JSON.stringify(env) : "";
  const [result, setResult] = useState(() => ({ text, ...validateNow(text, env) }));

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => {
      setResult({ text, ...validateNow(text, envKey ? (JSON.parse(envKey) as Record<string, string>) : undefined) });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [text, delay, envKey, enabled]);

  return {
    ok: result.ok,
    error: result.error,
    services: result.services,
    checking: enabled && result.text !== text,
  };
}

// ---------------------------------------------------------------------------
// CodeMirror extensions
// ---------------------------------------------------------------------------

const setErrorLines = StateEffect.define<number[]>();
const errorLineDecoration = Decoration.line({ class: "cm-home-error-line" });

/** Tints whole lines that carry an error. */
const errorLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, tr) {
    let next = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setErrorLines)) continue;
      const doc = tr.state.doc;
      const lines = [...new Set(effect.value)].filter((n) => n >= 1 && n <= doc.lines).sort((a, b) => a - b);
      next = Decoration.set(lines.map((n) => errorLineDecoration.range(doc.line(n).from)));
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const homeTheme = EditorView.theme(
  {
    "&": {
      color: "#e5e5e5",
      backgroundColor: "#000",
      fontSize: "12.5px",
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": {
      fontFamily: "var(--font-mono)",
      lineHeight: "1.65",
    },
    ".cm-content": { caretColor: "#fafafa", padding: "8px 0" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#fafafa" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      { backgroundColor: "rgb(255 255 255 / 0.16)" },
    ".cm-activeLine": { backgroundColor: "rgb(255 255 255 / 0.035)" },
    ".cm-gutters": {
      backgroundColor: "#000",
      color: "#525252",
      border: "none",
      borderRight: "1px solid rgb(255 255 255 / 0.08)",
    },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "#a3a3a3" },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 12px", minWidth: "36px" },
    ".cm-foldPlaceholder": { backgroundColor: "#171717", border: "1px solid #262626", color: "#a3a3a3" },
    ".cm-placeholder": { color: "#525252" },
    ".cm-home-error-line": { backgroundColor: "rgb(239 68 68 / 0.12)" },
    ".cm-lintRange-error": {
      backgroundImage: "none",
      textDecoration: "underline wavy #ef4444",
      textUnderlineOffset: "3px",
    },
    ".cm-gutter-lint": { width: "14px" },
    ".cm-gutter-lint .cm-gutterElement": { padding: "0 2px" },
    ".cm-lint-marker-error": {
      content: "none",
      width: "8px",
      height: "8px",
      borderRadius: "999px",
      backgroundColor: "#ef4444",
      marginTop: "7px",
    },
    ".cm-tooltip": {
      backgroundColor: "#0a0a0a",
      color: "#fafafa",
      border: "1px solid rgb(255 255 255 / 0.1)",
      borderRadius: "8px",
    },
    ".cm-tooltip-lint": { padding: "2px" },
    ".cm-diagnostic": { padding: "6px 8px", fontFamily: "var(--font-sans, inherit)", fontSize: "12px" },
    ".cm-diagnostic-error": { borderLeft: "3px solid #ef4444" },
    ".cm-panels": { backgroundColor: "#0a0a0a", color: "#fafafa" },
    ".cm-searchMatch": { backgroundColor: "rgb(255 255 255 / 0.18)" },
    ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "rgb(255 255 255 / 0.3)" },
    ".cm-matchingBracket": { backgroundColor: "rgb(255 255 255 / 0.12)", outline: "none" },
  },
  { dark: true },
);

/** Grayscale syntax colours: keys bright, values mid, punctuation and comments dim. */
const homeHighlight = HighlightStyle.define([
  { tag: [t.definition(t.propertyName), t.propertyName], color: "#fafafa", fontWeight: "500" },
  { tag: [t.string, t.special(t.string)], color: "#a3a3a3" },
  { tag: t.content, color: "#d4d4d4" },
  { tag: [t.lineComment, t.comment], color: "#5c5c5c", fontStyle: "italic" },
  { tag: [t.separator, t.punctuation, t.squareBracket, t.brace], color: "#737373" },
  { tag: [t.labelName, t.typeName, t.keyword, t.meta], color: "#bdbdbd" },
  { tag: t.attributeValue, color: "#a3a3a3" },
]);

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ComposeEditor({
  value,
  onChange,
  readOnly = false,
  validation,
  height = "22rem",
  summary,
  ariaLabel = "Compose file",
  id,
  autoFocus,
  placeholder,
  className,
  "data-testid": testId,
}: ComposeEditorProps) {
  const viewRef = useRef<EditorView | null>(null);
  const [ready, setReady] = useState(false);
  // Keyed by content: callers often pass a fresh validation object on every render.
  const issuesKey = JSON.stringify(composeIssues(validation));
  const issues = useMemo(() => JSON.parse(issuesKey) as ComposeIssue[], [issuesKey]);
  const showSummary = summary ?? validation != null;
  const baseId = useId();
  const issuesId = showSummary ? `${baseId}-issues` : undefined;

  const extensions = useMemo<Extension[]>(
    () => [
      yaml(),
      homeTheme,
      syntaxHighlighting(homeHighlight),
      errorLineField,
      lintGutter(),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        "aria-label": ariaLabel,
        ...(id ? { id } : {}),
        ...(issuesId ? { "aria-describedby": issuesId } : {}),
      }),
    ],
    // Kept stable on purpose: a reconfigure would drop the lint state set by setDiagnostics.
    [ariaLabel, id, issuesId],
  );

  // Push markers + line tint into the editor whenever the validation changes.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !ready) return;
    const doc = view.state.doc;
    const diagnostics: Diagnostic[] = [];
    const lines: number[] = [];
    for (const issue of issues) {
      const lineNo = issue.line ?? lineFromMessage(issue.message);
      if (!lineNo || lineNo < 1 || lineNo > doc.lines) continue;
      const line = doc.line(lineNo);
      const from = issue.column ? Math.min(line.from + issue.column - 1, line.to) : line.from;
      const to = line.to > from ? line.to : Math.min(from + 1, doc.length);
      diagnostics.push({
        from,
        to,
        severity: "error",
        message: issue.hint ? `${issue.message}\n${issue.hint}` : issue.message,
      });
      lines.push(lineNo);
    }
    view.dispatch(setDiagnostics(view.state, diagnostics));
    view.dispatch({ effects: setErrorLines.of(lines) });
  }, [issues, ready]);

  const jumpTo = useCallback((lineNo: number) => {
    const view = viewRef.current;
    if (!view) return;
    const n = Math.min(Math.max(1, lineNo), view.state.doc.lines);
    const line = view.state.doc.line(n);
    view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
    view.focus();
  }, []);

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)} data-testid={testId}>
      <div
        className={cn(
          "overflow-hidden rounded-lg border bg-black focus-within:ring-3 focus-within:ring-ring/50",
          issues.length > 0 ? "border-status-error/60" : "border-border focus-within:border-ring",
        )}
      >
        <CodeMirror
          value={value}
          onChange={onChange ? (v) => onChange(v) : undefined}
          readOnly={readOnly}
          editable={!readOnly}
          height={height}
          theme="none"
          autoFocus={autoFocus}
          placeholder={placeholder}
          extensions={extensions}
          basicSetup={{
            lineNumbers: true,
            foldGutter: true,
            highlightActiveLine: !readOnly,
            highlightActiveLineGutter: !readOnly,
            autocompletion: false,
            searchKeymap: true,
            bracketMatching: true,
            closeBrackets: true,
            indentOnInput: true,
            tabSize: 2,
          }}
          indentWithTab
          onCreateEditor={(view) => {
            viewRef.current = view;
            setReady(true);
          }}
        />
      </div>

      {showSummary ? (
        issues.length > 0 ? (
          <ul id={issuesId} role="alert" className="space-y-1.5" data-testid="compose-editor-issues">
            {issues.map((issue, i) => {
              const lineNo = issue.line ?? lineFromMessage(issue.message);
              return (
                <li key={`${i}-${issue.message}`} className="flex items-start gap-2 text-sm">
                  <Warning size={16} aria-hidden className="mt-0.5 shrink-0 text-status-error" />
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-foreground">
                      {lineNo ? (
                        <button
                          type="button"
                          onClick={() => jumpTo(lineNo)}
                          className="mr-1.5 rounded font-mono text-xs text-status-error underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                        >
                          Line {lineNo}
                        </button>
                      ) : null}
                      {issue.message}
                    </p>
                    {issue.hint ? <p className="text-xs text-muted-foreground">{issue.hint}</p> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p id={issuesId} className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Check size={14} aria-hidden className="text-status-running" />
            No problems found
          </p>
        )
      ) : null}
    </div>
  );
}

/** Starter file for new stacks: one service, a named volume, a published port. */
export const STARTER_COMPOSE = `services:
  web:
    image: nginx:alpine
    restart: unless-stopped
    ports:
      - "8080:80"
    volumes:
      - web-data:/usr/share/nginx/html

volumes:
  web-data:
`;
