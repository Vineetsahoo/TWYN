import * as T from "@radix-ui/react-tabs";
import { cn } from "@/lib/utils";

export const Tabs = T.Root;
export const TabsContent = T.Content;

export function TabsList({ children, className }: { children: React.ReactNode; className?: string }) {
  return <T.List className={cn("flex overflow-x-auto border-b border-line", className)}>{children}</T.List>;
}

export function TabsTrigger({ value, children }: { value: string; children: React.ReactNode }) {
  return (
    <T.Trigger
      value={value}
      className="-mb-px border-b-2 border-transparent px-3.5 py-2.5 font-medium whitespace-nowrap text-fg-2 transition-colors duration-150 hover:text-fg data-[state=active]:border-fg data-[state=active]:text-fg"
    >
      {children}
    </T.Trigger>
  );
}
