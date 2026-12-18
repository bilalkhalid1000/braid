import { useEffect, useRef, useState, type ReactNode } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { Combo, type ComboOption } from "./Combo";
import { SCRIM } from "../lib/overlay";

export interface DialogField {
  key: string;
  label: string;
  value?: string;
  placeholder?: string;
  /** Adds a Browse button that opens the native folder picker. */
  browse?: boolean;
  /** Allowed to be submitted empty. */
  optional?: boolean;
  /** Turns the field into a searchable list. A value that matches nothing in
   *  it is still valid — that is how something new gets named. */
  options?: ComboOption[];
  /** A line under the field describing what the current value will do. */
  describe?: (value: string) => string | undefined;
}

export interface DialogCheckbox {
  key: string;
  label: string;
  value?: boolean;
  /** A line under the label: what ticking it will do, where the label alone
   *  cannot say. */
  note?: string;
}

export interface DialogSpec {
  title: string;
  message?: string;
  /** A file the dialog is about, shown in full in its own box: a path is too
   *  long to sit in a title, and the user should see exactly what is hit. */
  path?: string;
  /** Drawn under the message: what the action is about to do. Given the
   *  field values when it is a function, so it can follow what is typed. */
  graphic?: ReactNode | ((values: Record<string, string>) => ReactNode);
  fields?: DialogField[];
  checkboxes?: DialogCheckbox[];
  confirmLabel: string;
  danger?: boolean;
  /** Checkbox values arrive as the strings "true" and "false". */
  onConfirm: (values: Record<string, string>) => void;
}

/** WebView2 does not implement `window.prompt`, and `confirm` cannot be styled
 *  or keyboard-driven consistently. Everything that needs an answer goes
 *  through this instead. */
/* The rule that styled these lived on the label; each box carries it now. */
const FIELD =
  "min-w-0 flex-1 px-3 py-[5px] bg-surface border border-border rounded-sm " +
  "font-mono text-body focus:border-accent focus:outline-none";

/* The git flow setup form is eight fields tall, so the box scrolls rather than
   running off a short window. */
const FRAME =
  "grid w-[400px] grid-cols-[minmax(0,1fr)] max-h-[calc(100vh-64px)] gap-6 overflow-y-auto p-8 bg-raised " +
  "border border-border rounded-lg shadow-pop-lg focus:outline-none";

/** A title can hold a whole path, which has no spaces to wrap at. Offering a
 *  break after each slash keeps folder names whole where they fit. */
function breakable(text: string): ReactNode {
  const parts = text.split("/");
  return parts.map((part, i) => (
    <span key={i}>
      {part}
      {i < parts.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </span>
  ));
}

/** The folders are dim and the file name is bright, so the name is what the
 *  eye lands on however many folders sit before it. */
function PathBox({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <div className="px-4 py-3 bg-surface border border-border-soft rounded-sm font-mono text-small leading-[1.5] text-text-dim [overflow-wrap:anywhere]">
      {cut > 0 && breakable(path.slice(0, cut))}
      <span className="text-text">{path.slice(cut)}</span>
    </div>
  );
}

export function Dialog({ spec, onClose }: { spec: DialogSpec; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const field of spec.fields ?? []) initial[field.key] = field.value ?? "";
    for (const box of spec.checkboxes ?? []) initial[box.key] = String(box.value ?? false);
    return initial;
  });

  const firstInput = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => {
    firstInput.current?.select();

    // A dialog with no text field has nothing that autofocuses, and the key
    // handling below lives on this element -- without focus inside it, Escape
    // and Enter never arrive and the dialog can only be finished with a mouse.
    if (!firstInput.current) frame.current?.focus();
  }, []);

  /** Everything inside that can hold focus, in tab order. */
  const focusable = () =>
    Array.from(
      frame.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }

    // Tab cycles within the dialog. Without this it walks straight out into the
    // window behind the scrim, where the highlight vanishes and every key does
    // something to a repository the user cannot see.
    if (e.key === "Tab") {
      const stops = focusable();
      if (stops.length === 0) return;

      const first = stops[0]!;
      const last = stops[stops.length - 1]!;
      const here = document.activeElement;

      if (e.shiftKey && (here === first || here === frame.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && here === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }

    if (e.key === "Enter") {
      // A focused button already acts on Enter. Confirming here as well would
      // run Cancel and the confirm from one keystroke -- on a delete dialog,
      // pressing Enter on Cancel would delete the branch.
      if (e.target instanceof HTMLButtonElement) return;

      e.preventDefault();
      confirm();
    }
  };

  const missing = (spec.fields ?? []).some(
    (field) => !field.optional && values[field.key]?.trim() === "",
  );

  const confirm = () => {
    if (missing) return;

    const trimmed: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) trimmed[key] = value.trim();

    spec.onConfirm(trimmed);
    onClose();
  };

  const browse = async (key: string) => {
    const picked = await openDialog({ directory: true, multiple: false });
    if (typeof picked === "string") {
      setValues((v) => ({ ...v, [key]: picked }));
    }
  };

  return (
    <div className={SCRIM} onMouseDown={onClose}>
      <div
        className={FRAME}
        ref={frame}
        role="dialog"
        aria-modal="true"
        aria-label={spec.title}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <h2 className="m-0 text-lead font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]">
          {breakable(spec.title)}
        </h2>
        {spec.path && <PathBox path={spec.path} />}
        {spec.message && (
          <p className="m-0 leading-[1.5] whitespace-pre-wrap text-text-dim [overflow-wrap:anywhere]">{spec.message}</p>
        )}
        {typeof spec.graphic === "function" ? spec.graphic(values) : spec.graphic}

        {spec.fields?.map((field, index) => (
          <label className="grid gap-2 text-small text-text-dim" key={field.key}>
            <span>{field.label}</span>
            <div className="flex gap-3">
              {field.options ? (
                <Combo
                  inputRef={index === 0 ? firstInput : undefined}
                  autoFocus={index === 0}
                  value={values[field.key] ?? ""}
                  options={field.options}
                  placeholder={field.placeholder}
                  onChange={(next) => setValues((v) => ({ ...v, [field.key]: next }))}
                />
              ) : (
                <input
                  className={FIELD}
                  ref={index === 0 ? firstInput : undefined}
                  autoFocus={index === 0}
                  value={values[field.key] ?? ""}
                  placeholder={field.placeholder}
                  spellCheck={false}
                  onChange={(e) =>
                    setValues((v) => ({ ...v, [field.key]: e.target.value }))
                  }
                />
              )}
              {field.browse && (
                <button className="btn" onClick={() => void browse(field.key)}>
                  Browse
                </button>
              )}
            </div>
            {field.describe?.(values[field.key] ?? "") && (
              <span className="text-micro text-text-faint">
                {field.describe(values[field.key] ?? "")}
              </span>
            )}
          </label>
        ))}

        {spec.checkboxes?.map((box) => (
          <label
            className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 text-small text-text-dim"
            key={box.key}
          >
            <input
              type="checkbox"
              className="mt-[2px]"
              checked={values[box.key] === "true"}
              onChange={(e) =>
                setValues((v) => ({ ...v, [box.key]: String(e.target.checked) }))
              }
            />
            <span>{box.label}</span>
            {box.note && (
              <span className="col-start-2 text-micro leading-[1.45] text-text-faint">
                {box.note}
              </span>
            )}
          </label>
        ))}

        <div className="flex justify-end gap-4">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className={spec.danger ? "btn-danger" : "btn-primary"}
            disabled={missing}
            autoFocus={!spec.fields?.length}
            onClick={confirm}
          >
            {spec.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
