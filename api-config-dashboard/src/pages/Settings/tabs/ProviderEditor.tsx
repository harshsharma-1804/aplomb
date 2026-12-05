import type { FormEvent, ReactNode } from "react";
import { Btn, ErrorBanner, Modal } from "../../../components";
import { ProviderTestFeedback, type ProviderTest } from "./ProviderTestFeedback";
import "./provider-editor.css";

export const NO_PROVIDER_AUTH = "no-authentication";

export function ProviderEditor({
  title, description, editing, pending, error, result, onCancel, onSave, onTest, children,
}: {
  title: string;
  description: string;
  editing: boolean;
  pending?: "test" | "save";
  error: string;
  result?: ProviderTest;
  onCancel: () => void;
  onSave: (event: FormEvent) => void;
  onTest: () => void;
  children: ReactNode;
}) {
  const disabled = Boolean(pending);

  return <Modal title={title} description={description} width={760} onClose={() => !disabled && onCancel()}>
    <form className="provider-editor" onSubmit={onSave}>
      <div className="provider-editor__grid">{children}</div>
      {error && <ErrorBanner message={error} />}
      <footer className="provider-editor__footer">
        <div className="provider-editor__test">
          <Btn type="button" variant="secondary" disabled={disabled}
            onClick={event => { if (event.currentTarget.form?.reportValidity()) onTest(); }}>
            {pending === "test" ? "Testing…" : "Test connection"}
          </Btn>
          {result && <ProviderTestFeedback result={result} />}
        </div>
        <div className="provider-editor__actions">
          <Btn type="button" variant="secondary" disabled={disabled} onClick={onCancel}>Cancel</Btn>
          <Btn type="submit" disabled={disabled}>{pending === "save" ? "Saving…" : editing ? "Save provider" : "Add provider"}</Btn>
        </div>
      </footer>
    </form>
  </Modal>;
}
