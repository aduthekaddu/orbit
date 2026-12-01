import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { LoginForm } from "@/components/auth/auth-form";
import { firstRun, signupOpen } from "@/lib/instance-settings";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  if (firstRun()) redirect("/signup");
  return (
    <AuthShell title="Sign in">
      <LoginForm signupOpen={signupOpen()} />
    </AuthShell>
  );
}
