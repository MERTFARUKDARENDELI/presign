"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isValidSignature } from "@/lib/validation/schemas";

/** The link /transaction analyzes on arrival; only a well-formed signature is ever put in it. */
export function transactionLink(signature: string): string | null {
  const s = signature.trim();
  return isValidSignature(s) ? `/transaction?input=${encodeURIComponent(s)}` : null;
}

/** Paste a perps or prediction-market transaction signature and open its full analysis. */
export function SignatureBox() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const href = transactionLink(value);
        if (!href) {
          setError("That is not a Solana transaction signature (64 bytes in base58).");
          return;
        }
        setError(null);
        router.push(href);
      }}
    >
      <label htmlFor="trade-signature" className="text-sm font-medium text-zinc-200">Transaction signature</label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="trade-signature"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          maxLength={90}
          placeholder="Signature of a mainnet perps or prediction-market transaction"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "trade-signature-error" : undefined}
          className="border-zinc-800 bg-zinc-900 font-mono text-xs"
        />
        <Button type="submit">Analyze</Button>
      </div>
      {error && <p id="trade-signature-error" role="alert" className="text-sm text-amber-200">{error}</p>}
    </form>
  );
}
