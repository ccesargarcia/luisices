import * as React from "react";

import { cn } from "./utils";
import { isBetaDashboardRedesignEnabled } from "../../utils/betaHost";

const Input = React.forwardRef<
  HTMLInputElement,
  React.ComponentProps<"input">
>(({ className, type, ...props }, ref) => {
  const isBeta = isBetaDashboardRedesignEnabled();
  return (
    <input
      type={type}
      ref={ref}
      data-slot="input"
      className={cn(
        // Sem blur de fundo de propósito: dentro de superfícies roláveis com
        // transform (gaveta do vaul no mobile), um `backdrop-filter` por campo
        // quebra a rasterização do Chromium — no aparelho do Caio os campos do
        // formulário de pedido somiam durante a rolagem (print de 2026-12-21) e
        // no Chromium de teste renderizavam em blocos sólidos errados. O fundo
        // translúcido sobre as superfícies sólidas do app (bg-background/card)
        // mantém a mesma aparência sem amostrar o fundo. Ver
        // tests/unit/order-form-mobile-paint-structure.test.tsx.
        isBeta
          ? "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground flex h-10 w-full min-w-0 rounded-xl border border-glass-border bg-background/70 px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm"
          : "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 flex h-10 w-full min-w-0 rounded-lg border border-white/40 bg-white/40 px-3 py-1 text-base shadow-sm transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:border-white/15 dark:bg-black/20",
        "focus-visible:border-primary focus-visible:ring-secondary/50 focus-visible:ring-[3px]",
        "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
        className,
      )}
      {...props}
    />
  );
});

Input.displayName = "Input";

export { Input };
