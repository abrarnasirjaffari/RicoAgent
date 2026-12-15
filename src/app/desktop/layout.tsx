import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Rico — Desktop",
  description: "Rico local-first AI CFO & browser co-pilot desktop workspace",
};

export default function DesktopLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <div className="light bg-[#FFFFFF] text-[#111318]">{children}</div>;
}
