import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router-dom";
import { router } from "@/app/router";
import { API_BASE_URL } from "@/lib/api";
import { Toaster } from "@/components/ui/toast";
import "@/styles/index.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, staleTime: 5000, retry: 1 },
  },
});

async function start() {
  // Demo build: answer API calls in the browser from recorded sample data.
  if (import.meta.env.VITE_DEMO === "1") (await import("@/demo/mock")).installDemo(API_BASE_URL);
  ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>
  </React.StrictMode>,
  );
}
void start();
