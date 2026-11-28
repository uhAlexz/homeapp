/**
 * DOM helpers for the global context menu: text-field detection, selection
 * save/restore, clipboard with fallbacks, and the ⌘K bridge. Browser-only.
 */

export const isMac = (): boolean =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

/** "⌘" on Apple platforms, "Ctrl" elsewhere (used in shortcut hints). */
export const modKey = (): string => (isMac() ? "⌘" : "Ctrl ");

// ---------------------------------------------------------------------------
// Text fields
// ---------------------------------------------------------------------------

/** Input types that hold editable text (and therefore get Cut/Copy/Paste/Select all). */
const TEXT_INPUT_TYPES = new Set(["", "text", "search", "url", "tel", "password", "email", "number"]);

export interface TextFieldInfo {
  element: HTMLInputElement | HTMLTextAreaElement | HTMLElement;
  kind: "input" | "contenteditable";
  readOnly: boolean;
  isPassword: boolean;
  /** `null` when the browser can't report a selection (email/number inputs). */
  hasSelection: boolean | null;
  selectedText: string;
  /** Saved input selection (inputs/textareas). */
  inputRange: { start: number; end: number; direction: "forward" | "backward" | "none" } | null;
  /** Saved DOM range (contenteditable). */
  domRange: Range | null;
}

function editingHost(el: Element): HTMLElement | null {
  if (!(el instanceof HTMLElement) || !el.isContentEditable) return null;
  let host: HTMLElement = el;
  while (host.parentElement && host.parentElement.isContentEditable) host = host.parentElement;
  return host;
}

export function findTextField(target: Element): TextFieldInfo | null {
  const field = target.closest("input, textarea");
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    if (field instanceof HTMLInputElement && !TEXT_INPUT_TYPES.has(field.type)) return null;
    let inputRange: TextFieldInfo["inputRange"] = null;
    try {
      if (field.selectionStart !== null && field.selectionEnd !== null) {
        inputRange = {
          start: field.selectionStart,
          end: field.selectionEnd,
          direction: field.selectionDirection ?? "none",
        };
      }
    } catch {
      inputRange = null;
    }
    const selectedText = inputRange ? field.value.slice(inputRange.start, inputRange.end) : "";
    return {
      element: field,
      kind: "input",
      readOnly: field.readOnly || field.disabled,
      isPassword: field instanceof HTMLInputElement && field.type === "password",
      hasSelection: inputRange ? inputRange.end > inputRange.start : null,
      selectedText,
      inputRange,
      domRange: null,
    };
  }

  const host = editingHost(target);
  if (!host) return null;
  const selection = window.getSelection();
  let domRange: Range | null = null;
  if (selection && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    if (host.contains(range.commonAncestorContainer)) domRange = range.cloneRange();
  }
  const selectedText = domRange ? domRange.toString() : "";
  return {
    element: host,
    kind: "contenteditable",
    readOnly: false,
    isPassword: false,
    hasSelection: selectedText.length > 0,
    selectedText,
    inputRange: null,
    domRange,
  };
}

/** Focus the field and put its selection back where it was when the menu opened. */
export function restoreFieldSelection(info: TextFieldInfo): void {
  const el = info.element;
  el.focus({ preventScroll: true });
  if (info.kind === "input" && info.inputRange) {
    try {
      (el as HTMLInputElement | HTMLTextAreaElement).setSelectionRange(
        info.inputRange.start,
        info.inputRange.end,
        info.inputRange.direction,
      );
    } catch {
      // Inputs without selection APIs (email/number) keep whatever the browser has.
    }
  } else if (info.kind === "contenteditable" && info.domRange) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(info.domRange);
  }
}

function execCommand(command: string, value?: string): boolean {
  try {
    return document.execCommand(command, false, value);
  } catch {
    return false;
  }
}

/** Replace the current selection with `text`, keeping undo history and firing `input` for React. */
function insertText(info: TextFieldInfo, text: string): void {
  if (execCommand("insertText", text)) return;
  const el = info.element;
  if (info.kind === "input") {
    const field = el as HTMLInputElement | HTMLTextAreaElement;
    try {
      const start = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? field.value.length;
      field.setRangeText(text, start, end, "end");
    } catch {
      field.value += text;
    }
    // setRangeText bypasses React's value tracker, so this input event reaches onChange.
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

export function cutFromField(info: TextFieldInfo): void {
  restoreFieldSelection(info);
  if (execCommand("cut")) return;
  if (!info.selectedText) return;
  void writeClipboard(info.selectedText).then((ok) => {
    if (!ok) return;
    restoreFieldSelection(info);
    insertText(info, "");
  });
}

export function copyFromField(info: TextFieldInfo): void {
  restoreFieldSelection(info);
  if (execCommand("copy")) return;
  if (info.selectedText) void writeClipboard(info.selectedText);
}

/** Reads the clipboard (must be called inside the user gesture). Resolves false when blocked. */
export async function pasteIntoField(info: TextFieldInfo): Promise<boolean> {
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    return false;
  }
  restoreFieldSelection(info);
  insertText(info, text);
  return true;
}

export function selectAllInField(info: TextFieldInfo): void {
  const el = info.element;
  el.focus({ preventScroll: true });
  if (info.kind === "input") {
    (el as HTMLInputElement | HTMLTextAreaElement).select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

// ---------------------------------------------------------------------------
// Clipboard
// ---------------------------------------------------------------------------

/** True when a programmatic clipboard read is possible at all (secure context + API). */
export function canReadClipboard(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.readText === "function"
  );
}

/** Chrome/Edge expose the permission; Firefox/Safari throw (→ null = "will prompt"). */
export async function queryClipboardReadPermission(): Promise<PermissionState | null> {
  try {
    const status = await navigator.permissions.query({ name: "clipboard-read" as PermissionName });
    return status.state;
  } catch {
    return null;
  }
}

/**
 * Copy text to the clipboard. Uses the async Clipboard API when available (https / localhost)
 * and falls back to a hidden textarea + execCommand on plain-http homelab URLs.
 * Call it from a user gesture.
 */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (typeof window !== "undefined" && window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path.
  }
  if (typeof document === "undefined") return false;
  const active = document.activeElement as HTMLElement | null;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = execCommand("copy");
  textarea.remove();
  active?.focus?.({ preventScroll: true });
  return ok;
}

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

export function currentSelectionText(): string {
  if (typeof window === "undefined") return "";
  return window.getSelection()?.toString().trim() ?? "";
}

export function closestLink(target: Element): HTMLAnchorElement | null {
  const link = target.closest("a[href]");
  if (!(link instanceof HTMLAnchorElement)) return null;
  if (/^\s*javascript:/i.test(link.getAttribute("href") ?? "")) return null;
  return link;
}

interface NavigationLike {
  canGoBack?: boolean;
  canGoForward?: boolean;
}

/** Navigation API where supported (Chromium); otherwise `null` = unknown (keep items enabled). */
export function historyAbilities(): { back: boolean | null; forward: boolean | null } {
  const nav = (window as Window & { navigation?: NavigationLike }).navigation;
  return {
    back: typeof nav?.canGoBack === "boolean" ? nav.canGoBack : window.history.length > 1 ? null : false,
    forward: typeof nav?.canGoForward === "boolean" ? nav.canGoForward : null,
  };
}

const COMMAND_MENU = '[data-testid="command-menu"]';
const COMMAND_INPUT = `${COMMAND_MENU} [data-slot="command-input"]`;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Opens the ⌘K command menu (src/components/command-menu.tsx) and optionally pre-fills its query.
 * The command menu has no imperative "open with query" API and lives below this provider, so we
 * replay its own shortcut on `window` (where it listens) and then type into its cmdk input.
 */
export function openCommandMenu(query?: string): void {
  if (!document.querySelector(COMMAND_MENU)) {
    const mac = isMac();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", code: "KeyK", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }),
    );
  }
  if (!query) return;
  let frames = 0;
  const fill = () => {
    const input = document.querySelector<HTMLInputElement>(COMMAND_INPUT);
    if (input) {
      setInputValue(input, query);
      return;
    }
    if (++frames < 30) requestAnimationFrame(fill);
  };
  requestAnimationFrame(fill);
}
