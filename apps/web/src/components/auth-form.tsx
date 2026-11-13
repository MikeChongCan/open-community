import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { authErrorMessage } from "@terminus/client";
import { authClient } from "@/lib/api";

export type AuthMode = "otp" | "signIn" | "signUp" | "magicLink";

const input = "h-9 w-full rounded-md border bg-transparent px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

const titles: Record<AuthMode, string> = { otp: "邮箱验证码登录", signIn: "密码登录", signUp: "注册", magicLink: "邮件链接登录" };

/**
 * Sign in or up. The email code is the default: no password to remember, and new emails get an
 * account on the first code (the server still applies invite-only and approval rules).
 */
export function AuthForm({
  initialMode = "otp",
  initialEmail = "",
  redirect = "/",
  onDone,
}: {
  initialMode?: AuthMode;
  initialEmail?: string;
  /** Where the magic link lands (an in-app path). */
  redirect?: string;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const switchTo = (next: AuthMode) => {
    setMode(next);
    setError(null);
    setCodeSent(false);
    setLinkSent(false);
  };

  async function sendCode() {
    setError(null);
    setPending(true);
    const result = await authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" });
    setPending(false);
    if (result.error) return setError(authErrorMessage(result.error, "发送失败，请重试"));
    setCodeSent(true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === "otp" && !codeSent) return sendCode();
    setError(null);
    setPending(true);
    const result =
      mode === "otp"
        ? await authClient.signIn.emailOtp({ email, otp })
        : mode === "signIn"
          ? await authClient.signIn.email({ email, password })
          : mode === "signUp"
            ? await authClient.signUp.email({ email, password, name })
            : await authClient.signIn.magicLink({ email, callbackURL: `${window.location.origin}${redirect}` });
    setPending(false);
    if (result.error) return setError(authErrorMessage(result.error, "出错了，请重试"));
    if (mode === "magicLink") return setLinkSent(true);
    onDone();
  }

  const submitLabel = mode === "otp" ? (codeSent ? "登录" : "发送验证码") : mode === "magicLink" ? "发送登录链接" : titles[mode];

  return (
    <div className="space-y-6">
      <h1 className="text-title">{titles[mode]}</h1>
      {linkSent ? (
        <p className="text-sm text-muted-foreground">登录链接已发送到 {email}，请查收邮件。</p>
      ) : (
        <form className="space-y-3" onSubmit={submit}>
          {mode === "signUp" && <input className={input} placeholder="名字" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />}
          <input
            className={input}
            type="email"
            placeholder="邮箱"
            autoComplete="email"
            required
            readOnly={mode === "otp" && codeSent}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {(mode === "signIn" || mode === "signUp") && (
            <input
              className={input}
              type="password"
              placeholder="密码（至少 8 位）"
              autoComplete={mode === "signUp" ? "new-password" : "current-password"}
              minLength={8}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
          {mode === "otp" && codeSent && (
            <>
              <p className="text-sm text-muted-foreground">6 位验证码已发送到 {email}，5 分钟内有效。</p>
              <input
                className={`${input} tracking-[0.5em]`}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                pattern="\d{6}"
                maxLength={6}
                required
                autoFocus
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
              />
            </>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
          <Button type="submit" className="w-full" disabled={pending || (mode === "otp" && codeSent && otp.length !== 6)}>
            {submitLabel}
          </Button>
          {mode === "otp" && codeSent && (
            <div className="flex justify-between text-sm">
              <Button variant="link" className="h-auto p-0" onClick={() => (setCodeSent(false), setOtp(""), setError(null))}>
                换个邮箱
              </Button>
              <Button variant="link" className="h-auto p-0" disabled={pending} onClick={() => sendCode()}>
                重新发送
              </Button>
            </div>
          )}
        </form>
      )}
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        {(["otp", "signIn", "signUp", "magicLink"] as const)
          .filter((m) => m !== mode)
          .map((m) => (
            <Button key={m} variant="link" className="h-auto p-0" onClick={() => switchTo(m)}>
              {{ otp: "邮箱验证码", signIn: "用密码登录", signUp: "注册新账号", magicLink: "邮件链接登录" }[m]}
            </Button>
          ))}
      </div>
    </div>
  );
}
