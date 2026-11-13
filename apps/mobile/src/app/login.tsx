import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Image, KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, View, type TextInputProps } from "react-native";
import { authErrorMessage } from "@terminus/client";
import { authClient, baseUrl, fileSource } from "@/lib/api";
import { InsetGroup, RowSeparator } from "@/components/inset-grouped";
import { LegalConsent } from "@/components/legal-consent";
import { Button, Field, Heading } from "@/components/ui";
import { useColors } from "@/lib/colors";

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

/** The email code is the default on mobile: no link that opens in the wrong browser, no password to remember. */
type Mode = "otp" | "signIn" | "signUp";

export default function Login() {
  const session = authClient.useSession();
  const params = useLocalSearchParams<{ mode?: string }>();
  // "申请加入" on the About page opens the sign-up form.
  const [mode, setMode] = useState<Mode>(params.mode === "signUp" || params.mode === "signIn" ? params.mode : "otp");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function sendCode() {
    setError(null);
    setPending(true);
    const result = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: "sign-in" });
    setPending(false);
    if (result.error) return setError(authErrorMessage(result.error, "发送失败，请重试"));
    setCodeSent(true);
  }

  async function submit() {
    if (mode === "otp" && !codeSent) return sendCode();
    setError(null);
    setPending(true);
    const result =
      mode === "otp"
        ? await authClient.signIn.emailOtp({ email: email.trim(), otp })
        : mode === "signIn"
          ? await authClient.signIn.email({ email, password })
          : await authClient.signUp.email({ email, password, name });
    setPending(false);
    if (result.error) setError(authErrorMessage(result.error, "出错了，请重试"));
    // On success the session updates and the redirect below takes over.
  }

  const switchTo = (next: Mode) => {
    setMode(next);
    setError(null);
    setCodeSent(false);
    setOtp("");
  };

  const c = useColors();
  // The community's name and logo (public, no sign-in): the iOS form is headed by them.
  const about = useQuery({
    queryKey: ["public-about"],
    queryFn: async (): Promise<{ name: string; logoUrl: string | null }> => {
      const res = await fetch(`${baseUrl}/api/public/about`);
      if (!res.ok) throw new Error("社区不存在");
      return res.json();
    },
    enabled: ios,
    retry: false,
  });
  if (session.data) return <Redirect href="/" />;

  const input = "h-11 rounded-md border border-input bg-background px-3 text-body text-foreground";
  const canSubmit = mode === "otp" ? (codeSent ? otp.length === 6 : !!email) : !!email && password.length >= 8;
  const title = { otp: "邮箱验证码登录", signIn: "密码登录", signUp: "注册" }[mode];
  const action = mode === "otp" ? (codeSent ? "登录" : "发送验证码") : mode === "signIn" ? "登录" : "注册";
  const links = (["otp", "signIn", "signUp"] as const).filter((m) => m !== mode);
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
        {about.data && (
          <View style={{ alignItems: "center", gap: 8, paddingHorizontal: 20 }}>
            {about.data.logoUrl ? (
              <View accessibilityElementsHidden style={{ width: 72, height: 72, borderRadius: 16, borderCurve: "continuous", overflow: "hidden" }}>
                <Image source={fileSource(about.data.logoUrl)} accessibilityIgnoresInvertColors style={{ width: 72, height: 72 }} />
              </View>
            ) : (
              <View accessibilityElementsHidden style={{ width: 72, height: 72, borderRadius: 16, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}>
                <Text style={{ fontSize: 30, fontWeight: "600", color: c.label }}>{about.data.name.slice(0, 1)}</Text>
              </View>
            )}
            <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.secondaryLabel }}>
              {about.data.name}
            </Text>
          </View>
        )}
        <Text accessibilityRole="header" dynamicTypeRamp="largeTitle" style={{ fontSize: 34, fontWeight: "700", color: c.label, paddingHorizontal: 20 }}>
          {title}
        </Text>
        <InsetGroup footer={otpStep ? `6 位验证码已发送到 ${email}，5 分钟内有效。` : undefined}>
          {mode === "signUp" && <FieldRow placeholder="名字" textContentType="name" autoComplete="name" value={name} onChangeText={setName} />}
          <FieldRow
            placeholder="邮箱"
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
              placeholder="密码（至少 8 位）"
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
              accessibilityLabel="验证码"
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              value={otp}
              onChangeText={(t) => setOtp(t.replace(/\D/g, ""))}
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
          <Button label={action} disabled={pending || !canSubmit} onPress={submit} />
          {otpStep && <Button variant="ghost" label="没收到？重新发送" disabled={pending} onPress={sendCode} />}
        </View>
        <View style={{ flexDirection: "row", justifyContent: "center", gap: 16 }}>
          {links.map((m) => (
            <Button key={m} small variant="ghost" label={{ otp: "邮箱验证码", signIn: "用密码登录", signUp: "注册新账号" }[m]} onPress={() => switchTo(m)} />
          ))}
        </View>
        <View style={{ alignItems: "center" }}>
          <Button small variant="ghost" label="还不是成员？了解这个社区" onPress={() => router.push("/about")} />
        </View>
        <LegalConsent />
      </ScrollView>
    );
  }
  if (process.env.EXPO_OS === "android") {
    // Material 3: outlined text fields with labels, a full-width filled button, text buttons for the other ways in.
    // Edge to edge the window does not resize for the keyboard, so the scroll view pads for it itself.
    return (
      <KeyboardAvoidingView behavior="padding" className="flex-1 bg-background">
        <ScrollView className="flex-1" contentContainerClassName="grow justify-center gap-4 p-6" keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled">
          <Image source={require("../../assets/icon.png")} accessibilityIgnoresInvertColors style={{ width: 72, height: 72, borderRadius: 18, alignSelf: "center" }} />
          <Text accessibilityRole="header" className="mb-2 text-center text-foreground" style={{ fontSize: 28, lineHeight: 36 }}>
            {title}
          </Text>
          {mode === "signUp" && <Field label="名字" autoComplete="name" value={name} onChangeText={setName} />}
          <Field
            label="邮箱"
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
            <Field label="密码" hint={mode === "signUp" ? "至少 8 位" : undefined} secureTextEntry autoComplete={mode === "signUp" ? "new-password" : "current-password"} value={password} onChangeText={setPassword} />
          )}
          {mode === "otp" && codeSent && (
            <Field
              label="验证码"
              hint={`6 位验证码已发送到 ${email}，5 分钟内有效。`}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              value={otp}
              onChangeText={(t) => setOtp(t.replace(/\D/g, ""))}
              style={{ textAlign: "center", fontSize: 22, letterSpacing: 8 }}
            />
          )}
          {error && <Text className="text-sm text-destructive">{error}</Text>}
          <Button label={action} disabled={pending || !canSubmit} onPress={submit} />
          {mode === "otp" && codeSent && <Button variant="ghost" label="没收到？重新发送" disabled={pending} onPress={sendCode} />}
          <View className="mt-2 flex-row justify-center gap-2">
            {links.map((m) => (
              <Button key={m} variant="ghost" label={{ otp: "邮箱验证码", signIn: "用密码登录", signUp: "注册新账号" }[m]} onPress={() => switchTo(m)} />
            ))}
          </View>
          <Button variant="ghost" className="self-center" label="还不是成员？了解这个社区" onPress={() => router.push("/about")} />
          <LegalConsent />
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
      {mode === "signUp" && <TextInput className={input} placeholder="名字" value={name} onChangeText={setName} />}
      <TextInput
        className={input}
        placeholder="邮箱"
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
          placeholder="密码（至少 8 位）"
          secureTextEntry
          textContentType={mode === "signUp" ? "newPassword" : "password"}
          autoComplete={mode === "signUp" ? "new-password" : "current-password"}
          value={password}
          onChangeText={setPassword}
        />
      )}
      {mode === "otp" && codeSent && (
        <>
          <Text className="text-sm text-muted-foreground">6 位验证码已发送到 {email}，5 分钟内有效。</Text>
          <TextInput
            className={`${input} text-center text-h2 tracking-[8px] text-foreground`}
            placeholder="000000"
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            value={otp}
            onChangeText={(t) => setOtp(t.replace(/\D/g, ""))}
          />
        </>
      )}
      {error && <Text className="text-sm text-destructive">{error}</Text>}
      <Pressable className="h-11 items-center justify-center rounded-md bg-primary disabled:opacity-50" disabled={pending || !canSubmit} onPress={submit}>
        <Text className="font-medium text-primary-foreground">{action}</Text>
      </Pressable>
      {mode === "otp" && codeSent && (
        <Pressable disabled={pending} onPress={sendCode}>
          <Text className="text-center text-sm text-muted-foreground">没收到？重新发送</Text>
        </Pressable>
      )}
      <View className="mt-2 flex-row justify-center gap-6">
        {links.map((m) => (
            <Pressable key={m} accessibilityRole="button" onPress={() => switchTo(m)} className="min-h-11 justify-center">
              <Text className="text-sm text-muted-foreground">{{ otp: "邮箱验证码", signIn: "用密码登录", signUp: "注册新账号" }[m]}</Text>
            </Pressable>
          ))}
      </View>
      <Pressable accessibilityRole="link" onPress={() => router.push("/about")} className="mt-4 min-h-11 items-center justify-center">
        <Text className="text-sm text-muted-foreground">还不是成员？了解这个社区</Text>
      </Pressable>
      <LegalConsent />
    </ScrollView>
  );
}
