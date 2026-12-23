import * as React from "react";
import { cn } from "@/lib/utils";

const field = "w-full rounded-lg border border-line-2 bg-surface px-3 py-1.5 text-base transition-[border-color,box-shadow] duration-150 placeholder:text-fg-3 hover:border-fg-3/60 focus:border-twin focus:shadow-[0_0_0_3px_var(--twin-soft)] focus:outline-none sm:text-sm";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => <input ref={ref} className={cn(field, "h-9", className)} {...props} />,
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => <textarea ref={ref} className={cn(field, "min-h-[84px] resize-y", className)} {...props} />,
);
Textarea.displayName = "Textarea";

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...props }, ref) => <select ref={ref} className={cn(field, "h-9 w-auto pr-8", className)} {...props} />,
);
Select.displayName = "Select";

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-[13px] font-medium text-fg-2">
      {label}
      {children}
      {hint && <span className="font-normal text-fg-3">{hint}</span>}
    </label>
  );
}
