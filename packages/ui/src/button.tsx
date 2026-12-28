import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "./cn.ts";

// shadcn's button, in Patina's colours. Rust is for the one main action, so most buttons are quiet.
const button = cva(
  "inline-flex items-center justify-center gap-2 rounded-md border px-3 py-1.5 text-sm font-medium whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-60",
  {
    variants: {
      variant: {
        primary: "border-rust bg-rust text-soot hover:bg-copper hover:border-copper",
        secondary: "border-seam bg-slag text-bone hover:border-ash",
        ghost: "border-transparent bg-transparent text-ash hover:text-bone",
      },
    },
    defaultVariants: { variant: "secondary" },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button>;

export function Button({ className, variant, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(button({ variant }), className)} {...props} />;
}
