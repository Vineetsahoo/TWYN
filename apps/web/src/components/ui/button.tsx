import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border text-[13.5px] font-medium transition-[background-color,border-color,color,opacity,transform,box-shadow] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:active:scale-100 disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-line-2 bg-surface text-fg shadow-card hover:border-fg-3/50 hover:bg-raised",
        primary: "border-accent bg-accent text-accent-fg hover:opacity-90",
        danger: "border-line-2 bg-surface text-crit hover:border-crit/50 hover:bg-crit/5",
        twin: "border-twin bg-twin text-white hover:opacity-90 dark:text-[#0d1119]",
        ghost: "border-transparent bg-transparent text-fg-2 hover:bg-raised hover:text-fg",
      },
      size: {
        md: "h-9 px-3.5 pointer-coarse:h-11",
        sm: "h-[30px] px-2.5 pointer-coarse:h-11",
        icon: "size-9 pointer-coarse:size-11",
      },
    },
    defaultVariants: { variant: "default", size: "md" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild, type, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : (type ?? "button")}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";
