import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LOCALE_NAMES, LOCALES } from "@terminus/i18n";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Image, KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, View, type TextInputProps } from "react-native";
import { authErrorMessage, formatNumber } from "@terminus/client";
import { authClient, baseUrl, fileSource } from "@/lib/api";
import { InsetGroup, RowSeparator } from "@/components/inset-grouped";
import { LegalConsent } from "@/components/legal-consent";
import { MoreMenu } from "@/components/more-menu";
import { SocialSignIn } from "@/components/social-sign-in";
import { Button, Field, Heading } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { chooseLocale, useLocale } from "@/lib/i18n";
import { RADIUS } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";

/** iOS: a text field as a row of an inset group (as the system sign-in forms), hairline under all but the last. */
function FieldRow({ last, style, ...props }: TextInputProps & { last?: boolean }) {
  const c = useColors();
  return (
    <View>
      <TextInput placeholderTextColor={c.placeholderText} accessibilityLabel={props.placeholder} {...props} style={[{ minHeight: 48, paddingHorizontal: 16, fontSize: 17, color: c.label }, style]} />
      {!last && <RowSeparator />}
    </View>
  );
}

/** Pick the app's language before signing in (remembered on this device): a globe button with the current language. */
function LanguageMenu() {
  const { t } = useLingui();
  const c = useColors();
  const locale = useLocale();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2 }}>
      <MoreMenu
        label={t`Language`}
        systemImage="globe"
        actions={LOCALES.map((l) => ({ label: LOCALE_NAMES[l], icon: l === locale ? "checkmark" : undefined, onPress: () => void chooseLocale(l) }))}
      />
      <Text style={{ fontSize: 13, color: c.secondaryLabel }}>{LOCALE_NAMES[locale]}</Text>
    </View>
  );
}

/** The email code is the default on mobile: no link that opens in the wrong browser, no password to remember. */
type Mode = "otp" | "signIn" | "signUp";

type Community = { name: string; logoUrl: string | null; description: string | null; memberCount: number };

/** Whose door this is: logo, name, and one line about them (their words, else how many are inside). */
function Door({ community }: { community?: Community }) {
  const { t } = useLingui();
  const c = useColors();
  const name = community?.name ?? t`Sign in`;
  const count = formatNumber(community?.memberCount ?? 0);
  const line =
    community?.description?.trim().split("\n")[0] ||
    (community?.memberCount ? plural(community.memberCount, { one: `${count} member`, other: `${count} members` }) : "");
  return (
    <View style={{ alignItems: "center", gap: 8, paddingHorizontal: 20 }}>
      {community &&
        (community.logoUrl ? (
          <View accessibilityElementsHidden style={{ width: 72, height: 72, borderRadius: RADIUS.sheet, borderCurve: "continuous", overflow: "hidden" }}>
            <Image source={fileSource(community.logoUrl)} accessibilityIgnoresInvertColors style={{ width: 72, height: 72 }} />
          </View>
        ) : (
          <View accessibilityElementsHidden style={{ width: 72, height: 72, borderRadius: RADIUS.sheet, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}>
            <Text style={{ fontSize: 30, fontWeight: "600", color: c.label }}>{community.name.slice(0, 1)}</Text>
          </View>
        ))}
      <Text accessibilityRole="header" dynamicTypeRamp={ios ? "largeTitle" : undefined} style={{ fontSize: 34, lineHeight: 41, fontWeight: "700", color: c.label, textAlign: "center" }}>
        {name}
      </Text>
      {!!line && (
        <Text numberOfLines={3} dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: 15, color: c.secondaryLabel, textAlign: "center" }}>
          {line}
        </Text>
      )}
    </View>
  );
}

export default function Login() {
  const { t } = useLingui();
  const insets = useSafeAreaInsets();
  const session = authClient.useSession();
  const params = useLocalSearchParams<{ mode?: string; error?: string; error_description?: string }>();
  // "Ask to join" on the About page opens the sign-up form.
  const [mode, setMode] = useState<Mode>(params.mode === "signUp" || params.mode === "signIn" ? params.mode : "otp");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // A Google / Apple browser sign-in that failed returns to /login?error=CODE via terminus://. The error is taken into
  // state as it arrives (during render, so the form never paints without it)...
  const returned = params.error ? `${params.error} ${params.error_description ?? ""}` : null;
  const [taken, setTaken] = useState<string | null>(null);
  if (returned !== taken) {
    setTaken(returned);
    if (params.error) setError(authErrorMessage({ code: params.error, message: params.error_description }, t`Couldn't sign in with that account. Try again.`));
  }
  // ...then consumed: a dismissed error must not come back, and the same error from a later attempt must show again.
  useEffect(() => {
    if (returned) router.setParams({ error: undefined, error_description: undefined });
  }, [returned]);

  async function sendCode() {
    setError(null);
    setPending(true);
    const result = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: "sign-in" });
    setPending(false);
    if (result.error) return setError(authErrorMessage(result.error, t`Couldn't send the code. Please try again.`));
    setCodeSent(true);
  }

  async function submit(code = otp) {
    if (mode === "otp" && !codeSent) return sendCode();
    setError(null);
    setPending(true);
    const result =
      mode === "otp"
        ? await authClient.signIn.emailOtp({ email: email.trim(), otp: code })
        : mode === "signIn"
          ? await authClient.signIn.email({ email, password })
          : await authClient.signUp.email({ email, password, name });
    setPending(false);
    if (result.error) setError(authErrorMessage(result.error, t`Something went wrong. Please try again.`));
    // On success the session updates and the redirect below takes over.
  }

  // The sixth digit is the last thing to do: no button to find after it.
  const typeCode = (text: string) => {
    const code = text.replace(/\D/g, "");
    setOtp(code);
    if (code.length === 6 && code !== otp && !pending) void submit(code);
  };

  const switchTo = (next: Mode) => {
    setMode(next);
    setError(null);
    setCodeSent(false);
    setOtp("");
  };

  const c = useColors();
  // The community's name, logo and a line about it (public, no sign-in): the form is headed by them.
  const about = useQuery({
    queryKey: ["public-about"],
    queryFn: async (): Promise<Community> => {
      const res = await fetch(`${baseUrl}/api/public/about`);
      if (!res.ok) throw new Error(t`This community doesn't exist`);
      return res.json();
    },
    retry: false,
  });
  if (session.data) return <Redirect href="/" />;

  const input = "h-11 rounded-md border border-input bg-background px-3 text-body text-foreground";
  const canSubmit = mode === "otp" ? (codeSent ? otp.length === 6 : !!email) : !!email && password.length >= 8;
  const title = { otp: t`Sign in with an email code`, signIn: t`Sign in with a password`, signUp: t`Sign up` }[mode];
  const action = mode === "otp" ? (codeSent ? t`Sign in` : t`Continue`) : mode === "signIn" ? t`Sign in` : t`Sign up`;
  const linkLabel = { otp: t`Email code`, signIn: t`Use a password`, signUp: t`Create an account` };
  const sentTo = t`We sent a 6-digit code to ${email}. It expires in 5 minutes.`;
  const links = (["otp", "signIn", "signUp"] as const).filter((m) => m !== mode);
  // One quiet button for the other ways, not a row of them.
  const otherWays = (
    <View style={{ alignItems: "center" }}>
      <MoreMenu
        fit
        label={t`Other ways to sign in`}
        actions={links.map((m) => ({ label: linkLabel[m], onPress: () => switchTo(m) }))}
        trigger={<Text style={{ fontSize: 15, fontWeight: "600", color: c.label, paddingHorizontal: 12, paddingVertical: 8 }}>{t`Other ways to sign in`}</Text>}
      />
    </View>
  );
  if (ios) {
    const otpStep = mode === "otp" && codeSent;
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}
        contentContainerStyle={{ flexGrow: 1, justifyContent: "center", gap: 20, paddingVertical: 40 }}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
      >
        <Door community={about.data} />
        <InsetGroup footer={otpStep ? sentTo : undefined}>
          {mode === "signUp" && <FieldRow placeholder={t`Name`} textContentType="name" autoComplete="name" value={name} onChangeText={setName} />}
          <FieldRow
            placeholder={t`Email`}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="email-address"
            autoComplete="email"
            textContentType={mode === "otp" ? "emailAddress" : "username"}
            editable={!otpStep}
            value={email}
            onChangeText={setEmail}
            last={mode === "otp" && !codeSent}
            style={otpStep ? { color: c.secondaryLabel } : undefined}
          />
          {mode !== "otp" && (
            <FieldRow
              placeholder={t`Password (at least 8 characters)`}
              secureTextEntry
              textContentType={mode === "signUp" ? "newPassword" : "password"}
              autoComplete={mode === "signUp" ? "new-password" : "current-password"}
              value={password}
              onChangeText={setPassword}
              last
            />
          )}
          {otpStep && (
            <FieldRow
              placeholder="000000"
              accessibilityLabel={t`Verification code`}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              value={otp}
              onChangeText={typeCode}
              last
              style={{ minHeight: 56, textAlign: "center", fontSize: 28, fontWeight: "600", letterSpacing: 8, fontVariant: ["tabular-nums"] }}
            />
          )}
        </InsetGroup>
        {error && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 32, marginTop: -12 }}>
            {error}
          </Text>
        )}
        <View style={{ paddingHorizontal: 16, gap: 8 }}>
          <Button label={action} disabled={pending || !canSubmit} onPress={() => void submit()} />
          {otpStep && <Button variant="ghost" label={t`Didn't get it? Send again`} disabled={pending} onPress={sendCode} />}
          {!otpStep && <SocialSignIn onError={setError} />}
        </View>
        {otherWays}
        <View style={{ alignItems: "center", paddingHorizontal: 16 }}>
          <Button small variant="ghost" label={t`Not a member yet? Learn about this community`} onPress={() => router.push("/about")} />
        </View>
        <LegalConsent />
        <LanguageMenu />
      </ScrollView>
    );
  }
  if (process.env.EXPO_OS === "android") {
    // Material 3: outlined text fields with labels, a full-width filled button, text buttons for the other ways in.
    // Edge to edge the window does not resize for the keyboard, so the scroll view pads for it itself.
    return (
      <KeyboardAvoidingView behavior="padding" className="flex-1 bg-background">
        <ScrollView className="flex-1" contentContainerClassName="grow justify-center gap-4 p-6" contentContainerStyle={{ paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled">
          <Door community={about.data} />
          {mode === "signUp" && <Field label={t`Name`} autoComplete="name" value={name} onChangeText={setName} />}
          <Field
            label={t`Email`}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="email-address"
            autoComplete="email"
            editable={!(mode === "otp" && codeSent)}
            value={email}
            onChangeText={setEmail}
          />
          {mode !== "otp" && (
            <Field label={t`Password`} hint={mode === "signUp" ? t`At least 8 characters` : undefined} secureTextEntry autoComplete={mode === "signUp" ? "new-password" : "current-password"} value={password} onChangeText={setPassword} />
          )}
          {mode === "otp" && codeSent && (
            <Field
              label={t`Verification code`}
              hint={sentTo}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              value={otp}
              onChangeText={typeCode}
              style={{ textAlign: "center", fontSize: 22, letterSpacing: 8 }}
            />
          )}
          {error && <Text className="text-sm text-destructive">{error}</Text>}
          <Button label={action} disabled={pending || !canSubmit} onPress={() => void submit()} />
          {mode === "otp" && codeSent && <Button variant="ghost" label={t`Didn't get it? Send again`} disabled={pending} onPress={sendCode} />}
          {!(mode === "otp" && codeSent) && <SocialSignIn onError={setError} />}
          {otherWays}
          <Button variant="ghost" className="self-center" label={t`Not a member yet? Learn about this community`} onPress={() => router.push("/about")} />
          <LegalConsent />
          <LanguageMenu />
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }
  return (
    // Scrolls above the keyboard, and a tap outside the fields puts it away: the links under the button stay reachable.
    <ScrollView
      className="flex-1 bg-card"
      contentContainerClassName="grow justify-center gap-3 p-6"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      <Heading className="mb-2 text-title">{title}</Heading>
      {mode === "signUp" && <TextInput className={input} placeholder={t`Name`} value={name} onChangeText={setName} />}
      <TextInput
        className={input}
        placeholder={t`Email`}
        autoCapitalize="none"
        keyboardType="email-address"
        autoComplete="email"
        textContentType={mode === "otp" ? "emailAddress" : "username"}
        editable={!(mode === "otp" && codeSent)}
        value={email}
        onChangeText={setEmail}
      />
      {mode !== "otp" && (
        <TextInput
          className={input}
          placeholder={t`Password (at least 8 characters)`}
          secureTextEntry
          textContentType={mode === "signUp" ? "newPassword" : "password"}
          autoComplete={mode === "signUp" ? "new-password" : "current-password"}
          value={password}
          onChangeText={setPassword}
        />
      )}
      {mode === "otp" && codeSent && (
        <>
          <Text className="text-sm text-muted-foreground">{sentTo}</Text>
          <TextInput
            className={`${input} text-center text-h2 tracking-[8px] text-foreground`}
            placeholder="000000"
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            value={otp}
            onChangeText={typeCode}
          />
        </>
      )}
      {error && <Text className="text-sm text-destructive">{error}</Text>}
      <Pressable className="h-11 items-center justify-center rounded-md bg-primary disabled:opacity-50" disabled={pending || !canSubmit} onPress={() => void submit()}>
        <Text className="font-medium text-primary-foreground">{action}</Text>
      </Pressable>
      {mode === "otp" && codeSent && (
        <Pressable disabled={pending} onPress={sendCode}>
          <Text className="text-center text-sm text-muted-foreground">{t`Didn't get it? Send again`}</Text>
        </Pressable>
      )}
      {!(mode === "otp" && codeSent) && <SocialSignIn onError={setError} />}
      <View className="mt-2 flex-row flex-wrap justify-center gap-x-6">
        {links.map((m) => (
          <Pressable key={m} accessibilityRole="button" onPress={() => switchTo(m)} className="min-h-11 justify-center">
            <Text className="text-sm text-muted-foreground">{linkLabel[m]}</Text>
          </Pressable>
        ))}
      </View>
      <Pressable accessibilityRole="link" onPress={() => router.push("/about")} className="mt-4 min-h-11 items-center justify-center">
        <Text className="text-center text-sm text-muted-foreground">{t`Not a member yet? Learn about this community`}</Text>
      </Pressable>
      <LegalConsent />
      <LanguageMenu />
    </ScrollView>
  );
}
