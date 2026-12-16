import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import { getAppPassword, safeNextPath } from "@/lib/auth/access";
import { loginAction } from "./actions";

export const metadata = { title: "Sign in · ClassyMail" };

async function LoginForm({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const configured = Boolean(getAppPassword());
  return (
    <form action={loginAction} className="flex w-full max-w-sm flex-col gap-3">
      <h1 className="text-xl font-semibold">Sign in</h1>
      {!configured && (
        <p className="text-sm text-destructive" role="alert">
          Remote access is disabled: set APP_PASSWORD (12+ characters) in .env and restart.
        </p>
      )}
      {error && configured && (
        <p className="text-sm text-destructive" role="alert">
          {error === "locked" ? "Too many failed attempts. Try again in 15 minutes." : "Incorrect password."}
        </p>
      )}
      <input type="hidden" name="next" value={safeNextPath(next)} />
      <input
        type="password"
        name="password"
        autoComplete="current-password"
        required
        autoFocus
        placeholder="Password"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <Button type="submit">Sign in</Button>
    </form>
  );
}

export default function LoginPage(props: PageProps<"/login">) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <Suspense>
        <LoginForm searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
