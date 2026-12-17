import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Rico Live Overlay",
  description: "Rico always-on-top floating pill and click-through screen overlay",
};

export default function OverlayLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <>
      <style>{`
        html, body {
          background: transparent !important;
          background-color: transparent !important;
          overflow: hidden !important;
          margin: 0 !important;
          padding: 0 !important;
        }
        nextjs-portal,
        #__next-build-watcher,
        [data-nextjs-toast],
        [data-next-badge-root] {
          display: none !important;
          visibility: hidden !important;
          pointer-events: none !important;
        }
      `}</style>
      <div className="bg-transparent w-screen h-screen overflow-hidden">
        {children}
      </div>
    </>
  );
}
