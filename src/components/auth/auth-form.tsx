"use client";

import { useEffect, useReducer, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { authClient } from "@/lib/auth-client";
import { AUTH_REDIRECT_RESET_MS, authSubmitTransition, runAuthSubmit, type AuthResult } from "@/lib/auth-submit";
import { forgetDrafts } from "@/lib/composer-drafts";
import { idleSubmit } from "@/lib/submit-state";
import { OrbitMark } from "@/components/orbit-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const noSubscribe = () => () => {};

// The fields keep their own text, and submit reads it from the form. On a slow connection people type before the
// page's scripts run, and React state would never see that text.
function typed(form: HTMLFormElement) {
  const data = new FormData(form);
  const field = (name: string) => String(data.get(name) ?? "");
  return { name: field("name"), email: field("email"), password: field("password") };
}

function useAuthSubmit(fallbackError: string) {
  const router = useRouter();
  const [submit, dispatch] = useReducer(authSubmitTransition, idleSubmit);
  const submitting = useRef(false);

  useEffect(() => {
    if (submit.status !== "succeeded") return;
    const timer = setTimeout(() => {
      submitting.current = false;
      dispatch({ type: "timeout" });
    }, AUTH_REDIRECT_RESET_MS);
    return () => clearTimeout(timer);
  }, [submit.status]);

  async function run(request: () => Promise<AuthResult>) {
    if (submitting.current) return;
    submitting.current = true;
    await runAuthSubmit({
      request,
      router,
      dispatch: (event) => {
        if (event.type === "fail") submitting.current = false;
        dispatch(event);
      },
      fallbackError,
    });
  }

  function onFieldChange() {
    dispatch({ type: "edit" });
  }

  return { submit, run, onFieldChange };
}

export function LoginForm({ signupOpen }: { signupOpen: boolean }) {
  const { submit, run, onFieldChange } = useAuthSubmit("Could not sign in");
  // No account's unsent text stays on a browser that shows the sign-in page, also text another tab saved after Sign out.
  useEffect(() => {
    forgetDrafts();
  }, []);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { email, password } = typed(event.currentTarget);
    await run(() => authClient.signIn.email({ email, password }));
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <Field id="email" label="Email">
        <Input
          id="email"
          type="email"
          name="email"
          onChange={onFieldChange}
          required
        />
      </Field>
      <Field id="password" label="Password">
        <Input
          id="password"
          type="password"
          name="password"
          onChange={onFieldChange}
          minLength={8}
          required
        />
      </Field>
      <FormError message={submit.status === "failed" ? submit.error : ""} />
      <SubmitButton pending={submit.status === "pending" || submit.status === "succeeded"}>Sign in</SubmitButton>
      {signupOpen ? <QuietLink href="/signup">Create account</QuietLink> : null}
    </form>
  );
}

/** `signIn` is false on an instance with no account, where the sign-in page only leads back here. */
export function SignupForm({ inviteToken, signIn = true }: { inviteToken?: string; signIn?: boolean }) {
  const { submit, run, onFieldChange } = useAuthSubmit("Could not create account");

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { name, email, password } = typed(event.currentTarget);
    await run(() => authClient.signUp.email({
      name,
      email,
      password,
      fetchOptions: inviteToken ? { headers: { "x-orbit-invite": inviteToken } } : undefined,
    }));
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <Field id="name" label="Name">
        <Input
          id="name"
          name="name"
          onChange={onFieldChange}
          required
        />
      </Field>
      <Field id="email" label="Email">
        <Input
          id="email"
          type="email"
          name="email"
          onChange={onFieldChange}
          required
        />
      </Field>
      <Field id="password" label="Password">
        <Input
          id="password"
          type="password"
          name="password"
          onChange={onFieldChange}
          minLength={8}
          required
        />
      </Field>
      <FormError message={submit.status === "failed" ? submit.error : ""} />
      <SubmitButton pending={submit.status === "pending" || submit.status === "succeeded"}>Create account</SubmitButton>
      {signIn ? <QuietLink href="/login">Sign in</QuietLink> : null}
    </form>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-meta text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}

function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="flex items-center gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-meta text-destructive"
    >
      <WarningCircleIcon weight="regular" className="size-3.5 shrink-0" />
      {message}
    </p>
  );
}

function SubmitButton({ pending, children }: { pending: boolean; children: React.ReactNode }) {
  // Disabled in the server's HTML and until the scripts run. A press before that would submit the bare form, which
  // reloads the page and empties the fields.
  const ready = useSyncExternalStore(noSubscribe, () => true, () => false);
  return (
    <Button
      type="submit"
      disabled={pending || !ready}
      aria-busy={pending}
      className="mt-1 w-full [&_svg]:[--primary:var(--primary-foreground)]"
    >
      {pending ? <OrbitMark busy className="size-4" /> : null}
      {children}
    </Button>
  );
}

export function QuietLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="self-center text-sm text-muted-foreground underline-offset-4 transition-colors duration-150 ease-orbit hover:text-foreground hover:underline"
    >
      {children}
    </Link>
  );
}
