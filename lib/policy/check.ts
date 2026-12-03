import { RULE_LABEL, type PolicyCheck, type PolicyRule } from "./types";

/** One policy rule's findings while it is evaluated: violations, what could not be checked, and whether it applied. */
export class Check {
  violations: string[] = [];
  unverifiable: string[] = [];
  applicable = false;
  constructor(readonly rule: PolicyRule) {}
  violate(s: string) {
    this.applicable = true;
    if (!this.violations.includes(s)) this.violations.push(s);
  }
  unknown(s: string) {
    this.applicable = true;
    if (!this.unverifiable.includes(s)) this.unverifiable.push(s);
  }
  done(): PolicyCheck {
    const status = this.violations.length ? "violation" : this.unverifiable.length ? "unverifiable" : this.applicable ? "pass" : "not-applicable";
    return { rule: this.rule, label: RULE_LABEL[this.rule], status, findings: [...this.violations, ...this.unverifiable] };
  }
}

/** Parses a decimal UI amount into raw units (extra fraction digits are dropped, which only makes the limit stricter). */
export function toRawUnits(amount: string, decimals: number): bigint {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((fraction.slice(0, decimals) || "0").padEnd(decimals, "0"));
}
