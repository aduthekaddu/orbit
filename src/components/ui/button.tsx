import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

// The prototype's buttons (proto/core/css/base.css): a variant paints the button and a size boxes it. Labelled buttons
// are the neutral .btn, quiet ones the .text-btn and .icon-btn, and the accent fill is kept for Send.
const neutral =
  "bg-fill-hover text-foreground inset-ring inset-ring-line hover:not-disabled:not-aria-disabled:bg-fill-press disabled:text-tertiary aria-disabled:text-tertiary";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md text-sm font-label whitespace-nowrap select-none transition-press motion-safe:active:not-disabled:not-aria-disabled:scale-(--press-scale) disabled:cursor-default aria-disabled:cursor-default [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: neutral,
        outline: neutral,
        secondary: neutral,
        destructive:
          "bg-fill-hover text-destructive inset-ring inset-ring-line hover:not-disabled:not-aria-disabled:bg-destructive/12 disabled:text-tertiary aria-disabled:text-tertiary",
        ghost:
          "text-muted-foreground hover:not-disabled:bg-fill-hover hover:not-disabled:text-foreground active:not-disabled:bg-fill-press active:not-disabled:text-foreground aria-expanded:bg-fill-selected aria-expanded:text-foreground disabled:text-tertiary disabled:opacity-50",
        primary:
          "bg-brand text-on-brand hover:not-disabled:not-aria-disabled:bg-(--accent-hover) active:not-disabled:not-aria-disabled:bg-(--accent-press) disabled:bg-fill-disabled disabled:text-tertiary",
        link: "h-auto px-0 text-foreground underline-offset-4 hover:underline",
      },
      size: {
        default: "h-8 px-3",
        // An alias of default until slices 26 to 31 rebuild its callers.
        sm: "h-8 px-3",
        xs: "h-7 px-2 text-meta [&_svg:not([class*='size-'])]:size-3.5",
        icon: "size-8",
        "icon-sm": "size-7",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button";
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
