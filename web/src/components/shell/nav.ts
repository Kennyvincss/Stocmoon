import { BarChart3, BookOpen, Briefcase, CalendarClock, HelpCircle, Home, Swords, Trophy } from "lucide-react";

export const NAV = [
  { href: "/", label: "Home", icon: Home },
  { href: "/markets", label: "Markets", icon: BarChart3 },
  { href: "/battles", label: "Battles", icon: Swords },
  { href: "/earnings", label: "Earnings", icon: CalendarClock },
  { href: "/leaderboard", label: "Leaderboard", icon: Trophy },
  { href: "/portfolio", label: "Portfolio", icon: Briefcase },
] as const;

/** Help section of the sidebar */
export const HELP_NAV = [
  { href: "/guide", label: "Getting started", icon: BookOpen },
  { href: "/how-it-works", label: "How it works", icon: HelpCircle },
] as const;

/** Bottom bar on phones (space for six) */
export const MOBILE_NAV = [
  { href: "/", label: "Home", icon: Home },
  { href: "/markets", label: "Markets", icon: BarChart3 },
  { href: "/leaderboard", label: "Ranks", icon: Trophy },
  { href: "/portfolio", label: "Portfolio", icon: Briefcase },
  { href: "/guide", label: "Guide", icon: BookOpen },
  { href: "/battles", label: "Battles", icon: Swords },
] as const;

export const isActive = (pathname: string, href: string) =>
  href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`) || (href === "/markets" && pathname.startsWith("/stocks"));
