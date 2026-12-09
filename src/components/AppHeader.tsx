"use client";

import Link from "next/link";
import type { ReactNode } from "react";

export type AppNavTab = "studio" | "lab" | "listen";

interface AppHeaderProps {
  active: AppNavTab;
  skipHref?: string;
  skipLabel?: string;
  maxWidthClass?: string;
  actions?: ReactNode;
}

const NAV_ITEMS: { id: AppNavTab; href: string; label: string; count?: string }[] = [
  { id: "studio", href: "/", label: "Studio" },
  { id: "lab", href: "/lab", label: "Test Lab", count: "15" },
  { id: "listen", href: "/listen", label: "Listening Test" },
];

export function AppHeader({
  active,
  skipHref = "#main-content",
  skipLabel = "Skip to content",
  maxWidthClass = "max-w-6xl",
  actions,
}: AppHeaderProps) {
  const renderNavLinks = () =>
    NAV_ITEMS.map((item) => {
      const isCurrent = item.id === active;
      return (
        <Link
          key={item.id}
          href={item.href}
          aria-current={isCurrent ? "page" : undefined}
          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 transition-colors ${
            isCurrent
              ? "bg-[#f4f5f9] font-semibold text-[#0d0d0f]"
              : "font-medium text-[#5c6070] hover:text-[#0d0d0f] hover:bg-[#f4f5f9]/70"
          }`}
        >
          <span>{item.label}</span>
          {item.count && (
            <span
              className={`text-[11px] font-mono tabular-nums ${
                isCurrent ? "text-[#ff5303]" : "text-[#8b90a0]"
              }`}
            >
              {item.count}
            </span>
          )}
        </Link>
      );
    });

  return (
    <>
      <a
        href={skipHref}
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-[#0d0d0f] focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-white"
      >
        {skipLabel}
      </a>

      <header className="sticky top-0 z-30 border-b border-[#e8eaf0] bg-white/95 backdrop-blur-sm">
        <div
          className={`mx-auto ${maxWidthClass} px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-3`}
        >
          {/* Left: Brand Wordmark */}
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 group shrink-0"
            aria-label="Onomato home"
          >
            <span
              aria-hidden="true"
              className="h-7 w-7 rounded-lg bg-[#0d0d0f] flex items-center justify-center gap-[2.5px] transition-colors group-hover:bg-[#ff5303]"
            >
              <span className="w-[2.5px] h-2 rounded-full bg-white" />
              <span className="w-[2.5px] h-3.5 rounded-full bg-white" />
              <span className="w-[2.5px] h-2.5 rounded-full bg-white" />
            </span>
            <span className="text-sm font-extrabold tracking-[0.08em] uppercase text-[#0d0d0f]">
              Onomato
            </span>
          </Link>

          {/* Center: Desktop Horizontal Navigation */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-1.5 text-[13px]"
          >
            {renderNavLinks()}
          </nav>

          {/* Right: Contextual Actions */}
          <div className="flex items-center gap-2 shrink-0">{actions}</div>
        </div>

        {/* Mobile Clean Secondary Nav Bar (prevents header overflow on narrow viewports) */}
        <nav
          aria-label="Mobile navigation"
          className="flex md:hidden items-center gap-1 border-t border-[#f0f1f6] px-4 py-1.5 text-xs overflow-x-auto"
        >
          {renderNavLinks()}
        </nav>
      </header>
    </>
  );
}
