import * as React from "react";

import { cn } from "./utils";
import { isBetaDashboardRedesignEnabled } from "../../utils/betaHost";

function Card({ className, ...props }: React.ComponentProps<"div">) {
  const isBeta = isBetaDashboardRedesignEnabled();
  return (
    <div
      data-slot="card"
      className={cn(
        isBeta
          ? "bg-card/80 text-card-foreground flex min-w-0 flex-col gap-6 overflow-hidden rounded-3xl border border-glass-border bg-clip-padding shadow-[var(--glass-shadow)] backdrop-blur-xl"
          : "bg-card text-card-foreground flex min-w-0 flex-col gap-6 overflow-hidden rounded-lg border border-white/40 bg-clip-padding shadow-[var(--glass-shadow)] backdrop-blur-[var(--glass-blur)] dark:border-[color:var(--glass-border)]",
        className,
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 pt-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6",
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <h4
      data-slot="card-title"
      className={cn("leading-none font-[var(--font-family-sans)]", className)}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <p
      data-slot="card-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className,
      )}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-6 [&:last-child]:pb-6", className)}
      {...props}
    />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center px-6 pb-6 [.border-t]:pt-6", className)}
      {...props}
    />
  );
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
};
