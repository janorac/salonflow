import { BarChart3, CalendarDays, Home, Package, Scissors, Settings, Users, type LucideIcon } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** shown in the mobile bottom bar */
  primary?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Pregled", icon: Home, primary: true },
  { href: "/calendar", label: "Koledar", icon: CalendarDays, primary: true },
  { href: "/customers", label: "Stranke", icon: Users, primary: true },
  { href: "/services", label: "Storitve", icon: Scissors, primary: true },
  { href: "/products", label: "Izdelki", icon: Package },
  { href: "/analytics", label: "Statistika", icon: BarChart3 },
  { href: "/settings", label: "Nastavitve", icon: Settings, primary: true },
];
