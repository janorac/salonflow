import type { Metadata } from "next";
import { Scissors } from "lucide-react";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Prijava" };

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-5 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <span className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-accent text-white">
            <Scissors className="size-7" aria-hidden />
          </span>
          <h1 className="text-2xl font-semibold">SalonFlow</h1>
          <p className="mt-1 text-ink-muted">Vaš urnik in naročila na enem mestu.</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6">
          <LoginForm />
        </div>
      </div>
    </main>
  );
}
