import type { Metadata } from "next";
import { LogoMark } from "@/components/brand/logo";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Prijava" };

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-5 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoMark size={72} className="mb-4" />
          <h1 className="text-[28px] font-bold tracking-tight">Salončić</h1>
          <p className="mt-1 text-ink-muted">Vaš urnik in naročila na enem mestu.</p>
        </div>
        <div className="rounded-card border border-line/80 bg-surface p-6 shadow-card">
          <LoginForm />
        </div>
      </div>
    </main>
  );
}
