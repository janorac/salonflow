import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils/cn";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-control font-medium transition-[background-color,box-shadow,color,opacity] duration-150 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-5 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-accent-gradient text-accent-ink shadow-accent hover:brightness-110 active:brightness-95",
        secondary: "border border-line bg-surface text-ink shadow-card hover:bg-surface-muted active:bg-canvas",
        ghost: "text-ink-muted hover:bg-ink/5 hover:text-ink",
        danger: "bg-danger text-white hover:opacity-90",
      },
      size: {
        md: "h-12 px-5 text-base",
        lg: "h-14 px-6 text-lg",
        sm: "h-10 px-4 text-sm",
      },
      block: { true: "w-full" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, block, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size, block }), className)} {...props} />;
}
