import Link from "next/link";
import type { ComponentProps, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/utils/cn";
import { buttonVariants } from "./button";
import type { VariantProps } from "class-variance-authority";

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "min-h-24 w-full rounded-control border border-line-strong bg-surface px-4 py-3 text-base text-ink placeholder:text-ink-muted/70",
        "focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15",
        className,
      )}
      {...props}
    />
  );
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "h-12 w-full rounded-control border border-line-strong bg-surface px-4 text-base text-ink",
        "focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15",
        className,
      )}
      {...props}
    />
  );
}

/** Large checkbox row – easy to hit on a tablet. */
export function CheckboxRow({
  name,
  label,
  description,
  defaultChecked,
  disabled,
}: {
  name: string;
  label: string;
  description?: string;
  defaultChecked?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-control border border-line bg-surface p-4 has-[:checked]:border-accent has-[:checked]:bg-accent-soft/50">
      <input
        type="checkbox"
        name={name}
        defaultChecked={defaultChecked}
        disabled={disabled}
        className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]"
      />
      <span>
        <span className="block font-medium">{label}</span>
        {description ? <span className="block text-sm text-ink-muted">{description}</span> : null}
      </span>
    </label>
  );
}

export function LinkButton({
  className,
  variant,
  size,
  block,
  ...props
}: ComponentProps<typeof Link> & VariantProps<typeof buttonVariants>) {
  return <Link className={cn(buttonVariants({ variant, size, block }), className)} {...props} />;
}

export function PageHeader({ title, description, actions, back }: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
}) {
  return (
    <header className="mb-6 space-y-2">
      {back ? (
        <Link href={back.href} className="inline-flex h-10 items-center text-sm font-medium text-ink-muted hover:text-ink">
          ← {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[34px] font-bold leading-tight tracking-tight">{title}</h1>
          {description ? <p className="mt-1 text-ink-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "accent" | "warning" | "danger"; children: ReactNode }) {
  const tones = {
    neutral: "bg-canvas text-ink-muted",
    accent: "bg-accent-soft text-accent",
    warning: "bg-warning-soft text-warning-ink",
    danger: "bg-danger-soft text-danger",
  };
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-sm", tones[tone])}>{children}</span>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="py-10 text-center text-ink-muted">{children}</p>;
}

export function ReadOnlyNotice() {
  return (
    <div className="mb-6 rounded-control bg-warning-soft px-4 py-3 text-sm text-warning-ink">
      Te nastavitve lahko spreminja lastnik ali vodja salona.
    </div>
  );
}
