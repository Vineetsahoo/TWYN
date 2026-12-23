import * as React from "react";
import * as D from "@radix-ui/react-dialog";
import { cn } from "@/lib/utils";

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({
  title,
  description,
  children,
  className,
  bare,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
  /** Skip the header (used by the command palette). */
  bare?: boolean;
}) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-40 bg-[#0d1119]/35 backdrop-blur-[2px] data-[state=closed]:animate-overlay-out data-[state=open]:animate-overlay-in" />
      <D.Content
        className={cn(
          "fixed top-[12vh] left-1/2 z-50 w-[min(560px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-xl border border-line-2 bg-surface shadow-float focus:outline-none data-[state=closed]:animate-dialog-out data-[state=open]:animate-dialog-in",
          className,
        )}
        aria-describedby={description ? undefined : undefined}
      >
        {bare ? (
          <D.Title className="sr-only">{title}</D.Title>
        ) : (
          <div className="border-b border-line px-5 py-4">
            <D.Title className="text-[15px] font-semibold">{title}</D.Title>
            {description && <D.Description className="mt-0.5 text-[13px] text-fg-2">{description}</D.Description>}
          </div>
        )}
        {bare && <D.Description className="sr-only">{description ?? title}</D.Description>}
        {children}
      </D.Content>
    </D.Portal>
  );
}

export const DialogFooter = ({ children }: { children: React.ReactNode }) => (
  <div className="flex justify-end gap-2 border-t border-line bg-raised/50 px-5 py-3">{children}</div>
);
