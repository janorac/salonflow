import { Suspense } from "react";
import { SettingsTabs, SettingsTabsList } from "./settings-tabs";

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="max-w-3xl">
      <h1 className="mb-4 text-3xl font-semibold tracking-tight">Nastavitve</h1>
      <Suspense fallback={<SettingsTabsList pathname="" />}>
        <SettingsTabs />
      </Suspense>
      {children}
    </div>
  );
}
