import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";

export function NotFoundPage() {
  return (
    <div className="mx-auto mt-[10vh] flex max-w-md flex-col items-center gap-3 text-center">
      <div className="font-mono text-fg-3">404</div>
      <h1 className="text-xl font-semibold">This page doesn't exist</h1>
      <Button asChild>
        <Link to="/">Back to mission control</Link>
      </Button>
    </div>
  );
}
