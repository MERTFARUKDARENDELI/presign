import { KeyRound, Wallet, WalletCards } from "lucide-react";
import { WALLET_NEED_LABEL, type WalletNeed } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const ICON = { none: WalletCards, optional: Wallet, required: KeyRound } as const;

/** What a feature needs, as words (plus an icon), so the requirement never depends on color. */
export function WalletNeedTag({ need, className }: { need: WalletNeed; className?: string }) {
  const Icon = ICON[need];
  return (
    <span className={cn("inline-flex items-center gap-1 text-[11px] leading-4", need === "required" ? "text-brand-soft" : "text-zinc-500", className)}>
      <Icon className="size-3" aria-hidden />
      {WALLET_NEED_LABEL[need]}
    </span>
  );
}
