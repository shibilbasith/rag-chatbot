import { AlertTriangle } from "lucide-react";
import { Link, isRouteErrorResponse, useRouteError } from "react-router";

export function RouteError() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : "Unknown error";
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="max-w-md rounded-2xl border bg-card p-6 text-center shadow-soft">
        <AlertTriangle className="mx-auto mb-3 size-6 text-destructive" />
        <h1 className="mb-1 font-semibold">Something went wrong</h1>
        <p className="mb-4 text-sm text-muted-foreground">{message}</p>
        <Link to="/" className="text-sm font-medium text-primary underline">
          Back to home
        </Link>
      </div>
    </div>
  );
}
