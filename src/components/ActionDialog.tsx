"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";

type DialogBase = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel: string;
};

type ConfirmDialogProps = DialogBase & {
  destructive?: boolean;
  onSubmit: () => Promise<void>;
};

type TextPromptDialogProps = DialogBase & {
  label: string;
  initialValue?: string;
  onSubmit: (value: string) => Promise<void>;
};

function ActionDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
}: DialogBase & { children: React.ReactNode }) {
  const restoreFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="action-dialog-overlay" />
        <Dialog.Content
          className="action-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus.current?.focus();
          }}
        >
          <Dialog.Title>{title}</Dialog.Title>
          {description && <Dialog.Description>{description}</Dialog.Description>}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, destructive = false, onSubmit }: ConfirmDialogProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    setPending(false);
    setError("");
  }, [open]);

  const submit = async () => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await onSubmit();
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Request failed");
    } finally {
      setPending(false);
    }
  };

  return (
    <ActionDialog open={open} onOpenChange={(next) => { if (next || !pending) onOpenChange(next); }} title={title} description={description} confirmLabel={confirmLabel}>
      <div className="action-dialog-actions">
        <button ref={cancelRef} type="button" className="action-dialog-cancel" disabled={pending} onClick={() => onOpenChange(false)}>Cancel</button>
        <button type="button" className={destructive ? "action-dialog-confirm destructive" : "action-dialog-confirm"} disabled={pending} onClick={() => void submit()}>{pending ? "Working…" : confirmLabel}</button>
      </div>
      {error && <p className="action-dialog-error" role="alert">{error}</p>}
    </ActionDialog>
  );
}

export function TextPromptDialog({ open, onOpenChange, title, description, confirmLabel, label, initialValue = "", onSubmit }: TextPromptDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    setPending(false);
    setError("");
  }, [initialValue, open]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await onSubmit(value);
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Request failed");
    } finally {
      setPending(false);
    }
  };

  return (
    <ActionDialog open={open} onOpenChange={(next) => { if (next || !pending) onOpenChange(next); }} title={title} description={description} confirmLabel={confirmLabel}>
      <form onSubmit={(event) => void submit(event)}>
        <label className="action-dialog-field">
          <span>{label}</span>
          <input ref={inputRef} value={value} autoFocus onChange={(event) => setValue(event.target.value)} />
        </label>
        <div className="action-dialog-actions">
          <button type="button" className="action-dialog-cancel" disabled={pending} onClick={() => onOpenChange(false)}>Cancel</button>
          <button type="submit" className="action-dialog-confirm" disabled={pending}>{pending ? "Working…" : confirmLabel}</button>
        </div>
        {error && <p className="action-dialog-error" role="alert">{error}</p>}
      </form>
    </ActionDialog>
  );
}
