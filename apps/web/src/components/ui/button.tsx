import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { selectedClass } from "@/components/ui/selected";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,scale] outline-none active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 data-pending:disabled:opacity-80 data-pending:[&_svg:not([data-spinner])]:hidden [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline: "border border-input bg-card hover:bg-muted",
        ghost: "hover:bg-muted",
        selected: selectedClass,
        link: "text-accent-foreground underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 gap-1.5 px-3",
        lg: "h-10 px-6",
        /** 44px: post actions, and anything a thumb aims at first. */
        touch: "h-11 min-w-11 gap-1.5 px-3",
        icon: "size-9",
        "icon-sm": "size-8",
        /** A small button whose label is a sentence: it wraps before it leaves a narrow screen. */
        wrap: "h-auto min-h-8 max-w-full shrink gap-1.5 px-3 py-1 text-left whitespace-normal",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

type ButtonProps = ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & {
    /** An action the person started that can take over a second (pay, upload, send): a spinner in place of the icon. */
    pending?: boolean;
  };

function Button({ className, variant, size, pending, disabled, children, ...props }: ButtonProps) {
  return (
    <ButtonPrimitive data-slot="button" data-pending={pending || undefined} aria-busy={pending || undefined} disabled={pending || disabled} className={cn(buttonVariants({ variant, size, className }))} {...props}>
      {pending ? (
        <>
          <Loader2 data-spinner className="animate-spin" aria-hidden />
          {children}
        </>
      ) : (
        children
      )}
    </ButtonPrimitive>
  );
}

export { Button, buttonVariants };
