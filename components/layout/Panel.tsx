import { AlertOctagon, AlertTriangle, CheckCircle2, Info, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Presign's shared surfaces. Every page builds from these, so a section, a warning, an empty
 * screen and a loading state look and read the same everywhere:
 *
 *   Panel       a titled section of a page or report
 *   Notice      a message with a tone (info, warning, danger, success), never color alone
 *   EmptyState  what to do on a screen with nothing to show yet
 *   LoadingState what is happening while a request runs, announced to screen readers
 */

export function Panel({
  title,
  description,
  actions,
  id,
  className,
  children,
  as: Heading = "h3",
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  id?: string;
  className?: string;
  children: ReactNode;
  as?: "h2" | "h3" | "h4";
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("min-w-0 scroll-mt-24 rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5", className)}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <Heading id={headingId} className="text-base font-semibold text-zinc-100">{title}</Heading>
          {description && <p className="mt-0.5 text-sm text-zinc-400">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

type Tone = "info" | "warning" | "danger" | "success";

const TONE: Record<Tone, { box: string; icon: typeof Info }> = {
  info: { box: "border-zinc-700 bg-zinc-900/60 text-zinc-200", icon: Info },
  warning: { box: "border-amber-500/40 bg-amber-500/10 text-amber-100", icon: AlertTriangle },
  danger: { box: "border-red-500/40 bg-red-500/10 text-red-100", icon: AlertOctagon },
  success: { box: "border-emerald-500/40 bg-emerald-500/10 text-emerald-100", icon: CheckCircle2 },
};

/** A message with an icon and a tone. Errors and dangers are announced as alerts, the rest as status. */
export function Notice({ tone = "info", title, children, className }: { tone?: Tone; title?: ReactNode; children?: ReactNode; className?: string }) {
  const { box, icon: Icon } = TONE[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("flex gap-3 rounded-xl border p-3 text-sm", box, className)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="opacity-90">{children}</div>}
      </div>
    </div>
  );
}

/** An empty screen is an invitation to act: what to do, what you will get, and a way to try it. */
export function EmptyState({ title, children, actions, className }: { title: ReactNode; children?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-2xl border border-dashed border-zinc-800 p-5 text-sm sm:p-6", className)}>
      <p className="font-medium text-zinc-100">{title}</p>
      {children && <div className="mt-3 text-zinc-400">{children}</div>}
      {actions && <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">{actions}</div>}
    </div>
  );
}

/** The steps a request is going through, then placeholders shaped like the result. */
export function LoadingState({ steps, blocks = [160, 240] }: { steps: string; blocks?: number[] }) {
  return (
    <div className="space-y-3" aria-live="polite" aria-busy="true">
      <p className="flex items-center gap-2 text-sm text-zinc-400">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> {steps}
      </p>
      {blocks.map((h, i) => (
        <Skeleton key={i} className="w-full rounded-2xl" style={{ height: h }} />
      ))}
    </div>
  );
}
