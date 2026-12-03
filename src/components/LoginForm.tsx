import { useState, type FormEvent } from "react";
import { Alert, Button, PasswordInput, Stack, Text, TextInput } from "@mantine/core";
import { login } from "../api/editor";
import type { ProblemError } from "../api/client";
import type { SessionInfoT } from "../api/types";

interface Props {
  /** Pre-filled login name (re-authentication keeps the name, never the token). */
  initialLogin?: string;
  onLoggedIn: (session: SessionInfoT) => void;
  submitLabel?: string;
}

/**
 * The server-wide session cap refused the login (`503 SESSIONS_FULL`, extras `mode` and `limit`):
 * read-only logins are refused at the cap; an edit login is refused only when no edit session has
 * been idle long enough to be ended.
 */
function sessionsFullText(problem: ProblemError): string {
  const limit = typeof problem.extra.limit === "number" ? ` (${problem.extra.limit})` : "";
  if (problem.extra.scope === "USER") {
    return `You already hold the most sessions one user may${limit}, and each is still logging in — try again shortly.`;
  }
  switch (problem.extra.mode) {
    case "READ_ONLY":
      return `The server already holds the most read-only sessions it allows${limit} — try again later.`;
    case "EDIT":
      return `The server already holds the most edit sessions it allows${limit}, and none has been idle long enough to be ended — try again later, or ask the administrator.`;
    default:
      return `The server already holds the most sessions it allows${limit} — try again later.`;
  }
}

/** Why a login was refused, worded from the problem code (rest README § The API). */
export function loginProblemText(problem: ProblemError): string {
  switch (problem.code) {
    case "FORGE_REFUSED":
      return "The forge refused the token, or it cannot read the repository.";
    case "FORGE_UNAVAILABLE":
      return "The forge did not answer — try again later.";
    case "CSRF":
      return "The session token expired — reload the page and try again.";
    case "RATE_LIMITED":
      return "Too many login attempts from here — wait a minute and try again.";
    case "SESSIONS_FULL":
      return sessionsFullText(problem);
    default:
      return problem.detail;
  }
}

/**
 * Login name + personal access token (PLAN-rule-editor §5.1.2). The token goes to the server
 * once, over the same origin, and lives only in the server-side session.
 */
export function LoginForm({ initialLogin = "", onLoggedIn, submitLabel = "Log in" }: Props) {
  const [loginName, setLoginName] = useState(initialLogin);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await login(loginName.trim(), token);
    setBusy(false);
    if (result.problem) {
      setError(loginProblemText(result.problem));
      return;
    }
    setToken("");
    onLoggedIn(result.data);
  }

  return (
    <form onSubmit={submit} aria-label="login">
      <Stack gap="sm">
        <TextInput
          label="Login name"
          value={loginName}
          onChange={(e) => setLoginName(e.currentTarget.value)}
          autoComplete="username"
        />
        <PasswordInput
          label="Personal access token"
          description="A forge token that can read the repository; one that can push gives edit mode."
          value={token}
          onChange={(e) => setToken(e.currentTarget.value)}
          autoComplete="current-password"
        />
        {error && (
          <Alert color="red" title="Login refused">
            <Text size="sm">{error}</Text>
          </Alert>
        )}
        <Button type="submit" loading={busy} disabled={!loginName.trim() || !token}>
          {submitLabel}
        </Button>
      </Stack>
    </form>
  );
}
