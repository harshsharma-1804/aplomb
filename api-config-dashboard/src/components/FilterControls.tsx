import { useId, type ReactNode } from "react";
import { Funnel, X } from "lucide-react";
import { Btn, Modal } from "./index";
import "./filter-controls.css";

export function FilterButton({ count, open, onClick }: { count: number; open: boolean; onClick: () => void }) {
  return <Btn variant="secondary" className="filter-button" aria-haspopup="dialog" aria-expanded={open}
    aria-label={count ? `Filters, ${count} active` : "Filters"} onClick={onClick}>
    <Funnel aria-hidden="true" />Filters{count > 0 && <span aria-hidden="true">{count}</span>}
  </Btn>;
}

export function FilterDialog({ title, children, canReset, onReset, onClose, onApply }: {
  title: string; children: ReactNode; canReset: boolean; onReset: () => void; onClose: () => void; onApply: () => void;
}) {
  const id = useId();
  return <Modal title={title} width={520} onClose={onClose} footer={<>
    <Btn variant="ghost" className="filter-reset" disabled={!canReset} onClick={onReset}>Reset to defaults</Btn>
    <Btn variant="secondary" onClick={onClose}>Cancel</Btn>
    <Btn type="submit" form={id}>Apply filters</Btn>
  </>}>
    <form className="filter-fields" id={id} onSubmit={event => { event.preventDefault(); onApply(); }}>
      {children}
    </form>
  </Modal>;
}

export function FilterChip({ children, icon, removeLabel, onRemove }: {
  children: ReactNode; icon?: ReactNode; removeLabel?: string; onRemove?: () => void;
}) {
  return onRemove
    ? <button type="button" className="filter-chip" aria-label={removeLabel} onClick={onRemove}>
        {icon}<span>{children}</span><X size={13} aria-hidden="true" />
      </button>
    : <span className="filter-chip">{icon}<span>{children}</span></span>;
}
