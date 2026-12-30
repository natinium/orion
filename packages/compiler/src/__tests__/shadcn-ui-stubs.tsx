import { createContext, useContext, type ReactNode } from "react";

/**
 * Deterministic stand-ins for the shadcn/ui surface, used ONLY by the
 * emitter RTL tests: the generated workspace imports `@/components/ui/*`,
 * and the vitest alias maps that prefix here. Each stub renders the native
 * element the real component wraps and honors the exact prop contract the
 * generated code uses (value/onValueChange, checked/onCheckedChange,
 * label htmlFor/id) — no styling, no radix.
 */

export function Card({ children }: { children?: ReactNode }) {
  return <div data-stub="card">{children}</div>;
}

export function CardHeader({ children }: { children?: ReactNode }) {
  return <div data-stub="card-header">{children}</div>;
}

export function CardTitle({ children }: { children?: ReactNode }) {
  return <div data-stub="card-title">{children}</div>;
}

export function CardDescription({ children }: { children?: ReactNode }) {
  return <p data-stub="card-description">{children}</p>;
}

export function CardContent({ children }: { children?: ReactNode }) {
  return <div data-stub="card-content">{children}</div>;
}

export function Input(props: {
  id?: string;
  value?: string;
  placeholder?: string;
  onChange?: (event: { target: { value: string } }) => void;
}) {
  return (
    <input
      id={props.id}
      value={props.value}
      placeholder={props.placeholder}
      onChange={(event) => props.onChange?.({ target: { value: event.target.value } })}
    />
  );
}

export function Textarea(props: {
  id?: string;
  value?: string;
  placeholder?: string;
  onChange?: (event: { target: { value: string } }) => void;
}) {
  return (
    <textarea
      id={props.id}
      value={props.value}
      placeholder={props.placeholder}
      onChange={(event) => props.onChange?.({ target: { value: event.target.value } })}
    />
  );
}

export function Button(props: {
  children?: ReactNode;
  type?: "submit" | "button" | "reset";
  variant?: string;
  size?: string;
  onClick?: () => void;
}) {
  return (
    <button type={props.type ?? "button"} onClick={props.onClick}>
      {props.children}
    </button>
  );
}

export function Checkbox(props: {
  id?: string;
  checked?: boolean | "indeterminate";
  onCheckedChange?: (checked: boolean | "indeterminate") => void;
}) {
  return (
    <input
      type="checkbox"
      id={props.id}
      checked={props.checked === true}
      onChange={(event) => props.onCheckedChange?.(event.target.checked)}
    />
  );
}

export function Badge({ children }: { children?: ReactNode; variant?: string }) {
  return <span data-stub="badge">{children}</span>;
}

const TabsContext = createContext<{
  value: string;
  onValueChange: (value: string) => void;
}>({ value: "", onValueChange: () => {} });

export function Tabs(props: {
  children?: ReactNode;
  value: string;
  className?: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <TabsContext.Provider value={{ value: props.value, onValueChange: props.onValueChange }}>
      <div data-stub="tabs" data-value={props.value}>
        {props.children}
      </div>
    </TabsContext.Provider>
  );
}

export function TabsList({ children }: { children?: ReactNode }) {
  return <div data-stub="tabs-list">{children}</div>;
}

export function TabsTrigger({ children, value }: { children?: ReactNode; value: string }) {
  const tabs = useContext(TabsContext);
  return (
    <button
      type="button"
      role="tab"
      data-value={value}
      data-state={tabs.value === value ? "active" : "inactive"}
      onClick={() => tabs.onValueChange(value)}
    >
      {children}
    </button>
  );
}

const SelectContext = createContext<{
  value: string;
  onValueChange: (value: string) => void;
}>({ value: "", onValueChange: () => {} });

export function Select(props: {
  children?: ReactNode;
  value?: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <SelectContext.Provider
      value={{ value: props.value ?? "", onValueChange: props.onValueChange ?? (() => {}) }}
    >
      <div data-stub="select" data-value={props.value}>
        {props.children}
      </div>
    </SelectContext.Provider>
  );
}

export function SelectTrigger({ children }: { children?: ReactNode; id?: string }) {
  return <div data-stub="select-trigger">{children}</div>;
}

export function SelectValue({ placeholder }: { placeholder?: string }) {
  return <span data-stub="select-value">{placeholder}</span>;
}

export function SelectContent({ children }: { children?: ReactNode }) {
  return <div data-stub="select-content">{children}</div>;
}

export function SelectItem({ children, value }: { children?: ReactNode; value: string }) {
  const select = useContext(SelectContext);
  return (
    <div
      data-stub="select-item"
      role="option"
      aria-selected={select.value === value}
      onClick={() => select.onValueChange(value)}
    >
      {children}
    </div>
  );
}

export function Separator() {
  return <hr data-stub="separator" />;
}
