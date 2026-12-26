import type { Metadata } from "next";
import PrivateClient from "./PrivateClient";

export const metadata: Metadata = {
  title: "Private check · Presign",
  description: "Check a Solana transaction in your own browser, through your own RPC provider, without sending it to Presign.",
};

export default function PrivatePage() {
  return <PrivateClient />;
}
