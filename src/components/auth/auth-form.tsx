"use client";

import { useEffect, useReducer, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { authClient } from "@/lib/auth-client";
import { AUTH_REDIRECT_RESET_MS, authSubmitTransition, runAuthSubmit, type AuthResult } from "@/lib/auth-submit";
import { idleSubmit } from "@/lib/submit-state";
import { INK_BUTTON } from "@/components/auth/auth-shell";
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

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { email, password } = typed(event.currentTarget);
    await run(() => authClient.signIn.email({ email, password }));
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <Field id="email" label="Email">
        <Input
          className={FIELD}
          id="email"
          type="email"
          name="email"
          onChange={onFieldChange}
          required
        />
      </Field>
      <Field id="password" label="Password">
        <Input
          className={FIELD}
          id="password"
          type="password"
          name="password"
          onChange={onFieldChange}
          minLength={8}
          required
        />
      </Field>
      <div className="mt-2 flex flex-col gap-3">
        <FormError message={submit.status === "failed" ? submit.error : ""} />
        <SubmitButton pending={submit.status === "pending" || submit.status === "succeeded"} saying="Signing in">Sign in</SubmitButton>
      </div>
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
          className={FIELD}
          id="name"
          name="name"
          onChange={onFieldChange}
          required
        />
      </Field>
      <Field id="email" label="Email">
        <Input
          className={FIELD}
          id="email"
          type="email"
          name="email"
          onChange={onFieldChange}
          required
        />
      </Field>
      <Field id="password" label="Password">
        <Input
          className={FIELD}
          id="password"
          type="password"
          name="password"
          onChange={onFieldChange}
          minLength={8}
          required
        />
      </Field>
      <div className="mt-2 flex flex-col gap-3">
        <FormError message={submit.status === "failed" ? submit.error : ""} />
        <SubmitButton pending={submit.status === "pending" || submit.status === "succeeded"} saying="Creating account">Create account</SubmitButton>
      </div>
      {signIn ? <QuietLink href="/login">Sign in</QuietLink> : null}
    </form>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

/** A form's field: 40px high, the only control on the page, on every pointer (docs/slices/32.md). */
const FIELD = "h-10";

/** The failure line over the submit: error-colored text with a 14px icon and no box. */
function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="flex min-w-0 items-start gap-1.5 text-sm text-destructive">
      <WarningCircleIcon weight="regular" className="mt-0.75 size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{message}</span>
    </p>
  );
}

function SubmitButton({ pending, saying, children }: { pending: boolean; saying: string; children: string }) {
  // Disabled in the server's HTML and until the scripts run. A press before that would submit the bare form, which
  // reloads the page and empties the fields. While the request runs the button keeps focus and its name, and the
  // label's shimmer is the wait (globals.css, [data-pending-label]). After Enter in a field focus stays in that field,
  // where the button's aria-busy is not announced, so a live region that is in the page from the start says it too.
  const ready = useSyncExternalStore(noSubscribe, () => true, () => false);
  return (
    <>
      <Button type="submit" data-ink="" disabled={!ready} aria-disabled={pending || undefined} aria-busy={pending} className={INK_BUTTON}>
        <span data-pending-label={pending ? "" : undefined} data-text={children}>
          {children}
        </span>
      </Button>
      <p role="status" className="sr-only">
        {pending ? saying : ""}
      </p>
    </>
  );
}

export function QuietLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="self-center text-sm text-muted-foreground transition-colors duration-(--dur-1) hover:text-foreground">
      {children}
    </Link>
  );
}
