import type { Metadata } from "next";
import {
  Cormorant_Garamond,
  JetBrains_Mono,
  Plus_Jakarta_Sans,
} from "next/font/google";
import type { ReactNode } from "react";
import { Providers } from "@/components/Providers";
import "./globals.css";

const cormorantGaramond = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-cormorant",
  display: "swap",
});

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-plus-jakarta",
  display: "swap",
});

const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title:
    "Vault Engineering — Protocolo Institucional de Ativos Tokenizados Regulados (EURt · USDt · GBPt)",
  description:
    "Protótipo acadêmico de transferência regulada on-chain, compliance explicável e mercado secundário fechado (Base Sepolia L2 / Ethereum Sepolia L1).",
  icons: {
    icon: [
      { url: "/vaultEngineering_logo.png", type: "image/png", sizes: "512x512" },
    ],
    shortcut: ["/vaultEngineering_logo.png"],
    apple: [
      { url: "/vaultEngineering_logo.png", type: "image/png", sizes: "180x180" },
    ],
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("vault-eng-theme");var d=t?t==="dark":true;var r=document.documentElement;if(d){r.classList.add("dark");r.style.colorScheme="dark";}else{r.classList.remove("dark");r.style.colorScheme="light";}}catch(e){}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="pt-BR"
      suppressHydrationWarning
      className={`${cormorantGaramond.variable} ${plusJakartaSans.variable} ${jetBrainsMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased selection:bg-gold-soft selection:text-ink">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
