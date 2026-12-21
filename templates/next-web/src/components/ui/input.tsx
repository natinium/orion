import { cn } from "@/lib/utils";
import type { InputHTMLAttributes } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {}

export function Input({ className, ...props }: InputProps) {
  return (
    <input
      className={cn(
        "h-9 w-full rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900",
        "placeholder:text-neutral-400",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900",
        "aria-invalid:border-red-600",
        className,
      )}
      {...props}
    />
  );
}
