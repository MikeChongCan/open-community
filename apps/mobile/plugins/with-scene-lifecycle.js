// iOS 27 SDK builds abort at launch unless the app adopts the UIScene life cycle. Expo 57 ships
// ExpoAppSceneDelegate, but its prebuild template still starts React Native from the app delegate.
const { withAppDelegate, withInfoPlist } = require("expo/config-plugins");

const START_IN_APP_DELEGATE = /\n#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\([\s\S]*?\)\n#endif\n/;

module.exports = function withSceneLifecycle(config) {
  config = withInfoPlist(config, (c) => {
    c.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          { UISceneConfigurationName: "Default Configuration", UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate" },
        ],
      },
    };
    return c;
  });
  return withAppDelegate(config, (c) => {
    if (c.modResults.language !== "swift") throw new Error("with-scene-lifecycle expects a Swift AppDelegate");
    let src = c.modResults.contents;
    if (src.includes("class SceneDelegate")) return c;
    if (!START_IN_APP_DELEGATE.test(src)) throw new Error("with-scene-lifecycle: AppDelegate template changed; update the plugin");
    src = src
      .replace("class AppDelegate: ExpoAppDelegate {", "class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {")
      .replace(START_IN_APP_DELEGATE, "\n")
      .concat("\nclass SceneDelegate: ExpoAppSceneDelegate {}\n");
    c.modResults.contents = src;
    return c;
  });
};
