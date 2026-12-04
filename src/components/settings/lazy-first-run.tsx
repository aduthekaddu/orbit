"use client";

import dynamic from "next/dynamic";
import { FeatureLoading } from "@/components/lazy-feature";

// Only a chat with no provider to answer it shows this form, so its code loads only then. The server render preloads
// it for that page.
export const FirstRun = dynamic(() => import("./first-run").then((module) => module.FirstRun), { loading: () => <FeatureLoading /> });
