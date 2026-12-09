import type { Metadata } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-jakarta",
  display: "swap",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Onomato — Vocal Imitation & Text → Verified Web Audio Synthesizers",
  description:
    "Make the sound with your mouth. Say what it is. Get an editable, acoustically verified Web Audio synthesizer graph you own.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${jakarta.variable} ${jetbrains.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col bg-white text-[#0d0d0f] selection:bg-[#ff5303]/15 selection:text-[#0d0d0f]">
        {children}
      </body>
    </html>
  );
}
