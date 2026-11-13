import { expect, test } from "bun:test";
import appJson from "../../app.json";

const { ios, android } = appJson.expo;

test("iOS declares camera and microphone usage descriptions for live", () => {
  expect(ios.infoPlist.NSCameraUsageDescription).toContain("相机");
  expect(ios.infoPlist.NSMicrophoneUsageDescription).toContain("麦克风");
});

test("iOS keeps background audio for the live room", () => {
  expect(ios.infoPlist.UIBackgroundModes).toContain("audio");
});

test("Android declares the live camera and audio permissions", () => {
  expect(android.permissions).toEqual(
    expect.arrayContaining([
      "android.permission.CAMERA",
      "android.permission.RECORD_AUDIO",
      "android.permission.MODIFY_AUDIO_SETTINGS",
    ]),
  );
});
