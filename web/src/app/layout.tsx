import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Providers } from "@/components/Providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vault.eng — Protocolo de Ativos Tokenizados Regulados (EURt · USDt · GBPt)",
  description:
    "Protótipo acadêmico de transferência regulada on-chain e mercado secundário fechado (Base Sepolia L2 / Ethereum Sepolia L1).",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body className="min-h-screen antialiased bg-slate-50 text-slate-900">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
