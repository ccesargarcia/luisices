"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner, ToasterProps } from "sonner";
import { isBetaDashboardRedesignEnabled } from "../../utils/betaHost";

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();
  const isBetaGlass = isBetaDashboardRedesignEnabled();

  // Mapear temas personalizados (deep-ocean, forest-glow, sunset-amber, etc.) para 'dark' no Sonner
  const effectiveTheme: ToasterProps["theme"] =
    theme === "light"
      ? "light"
      : theme === "system"
      ? "system"
      : "dark";

  return (
    <Sonner
      theme={effectiveTheme}
      className="toaster group z-toast"
      toastOptions={
        isBetaGlass
          ? {
              classNames: {
                toast:
                  "group toast font-sans rounded-2xl border border-glass-border bg-popover/90 text-popover-foreground shadow-[var(--glass-shadow)] backdrop-blur-xl",
                title: "text-sm font-semibold tracking-tight text-foreground",
                description: "text-xs text-muted-foreground",
                actionButton:
                  "rounded-xl bg-primary text-primary-foreground font-semibold px-3 py-1.5 text-xs hover:opacity-90 transition-opacity",
                cancelButton:
                  "rounded-xl bg-muted text-muted-foreground font-medium px-3 py-1.5 text-xs hover:bg-muted/80",
                closeButton:
                  "rounded-lg border border-glass-border bg-background/60 text-muted-foreground hover:text-foreground",
                success: "border-l-4 border-l-emerald-500 dark:border-l-emerald-400",
                warning: "border-l-4 border-l-amber-500 dark:border-l-amber-400",
                error: "border-l-4 border-l-destructive",
                info: "border-l-4 border-l-primary",
                loading: "border-l-4 border-l-primary/70",
              },
            }
          : {
              classNames: {
                toast:
                  "group toast font-sans shadow-xl border !opacity-100 backdrop-blur-none",
                description: "text-xs opacity-90",
                actionButton:
                  "bg-primary text-primary-foreground font-semibold px-3 py-1 rounded-md text-xs",
                cancelButton:
                  "bg-muted text-muted-foreground font-medium px-3 py-1 rounded-md text-xs",
              },
            }
      }
      style={
        (isBetaGlass
          ? {
              "--normal-bg": "var(--popover)",
              "--normal-text": "var(--popover-foreground)",
              "--normal-border": "var(--glass-border)",
              zIndex: "var(--z-toast)",
            }
          : {
              "--normal-bg": "var(--card)",
              "--normal-text": "var(--card-foreground)",
              "--normal-border": "var(--border)",
              zIndex: "var(--z-toast)",
            }) as React.CSSProperties
      }
      {...props}
    />
  );
};

export { Toaster };
