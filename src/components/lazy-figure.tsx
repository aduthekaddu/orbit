"use client";

import dynamic from "next/dynamic";

// A chat draws a figure only when it is empty or has no provider, so the figure's code loads only then. The server
// render preloads it for those pages. Until it runs, the box keeps the figure's 5:4 size, so nothing moves.
export const LazyFigure = dynamic(() => import("./figure").then((module) => module.Figure), {
  loading: () => <div className="w-full" style={{ aspectRatio: "5 / 4" }} />,
});
