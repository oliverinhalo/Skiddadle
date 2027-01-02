# Phone apps

The website works everywhere. The apps open that same website, and add what a browser cannot do:

- They keep sharing your location with the screen off. In a browser, sharing stops when the phone locks.
- They show the game outside the app. Android has a small floating map and a countdown on the lock screen, and the iPhone uses the lock screen and the Dynamic Island.
- Their phones can tell over Bluetooth who is right next to whom when somebody is caught.

## Installing

**Android.** Open the website on the phone and choose **More > Download the Android app**, or take `skiddadle.apk` from [Releases](https://github.com/oliverinhalo/Skidaddle/releases/latest). Android asks before it installs an app from outside the Play Store.

**iPhone.** Use Safari, then **Share > Add to Home Screen**. Each release also has `skiddadle-iphone-unsigned.ipa`. Apple only lets it install once it is signed with an Apple account, which tools such as Sideloadly or AltStore can do.

## Updates

| | How it updates |
|---|---|
| The game in the apps | With the website, a few minutes after each change. Nobody is interrupted during a game |
| The Android app itself | When its own code changes, it fetches the new version from Releases and puts it in place. It asks for permission once. From Android 12 it then does so quietly, after you put the app away |
| The iPhone app itself | By hand, because Apple does not let apps from outside the App Store replace themselves |

## Permissions

| Android and iPhone | Why |
|---|---|
| Location | To play. It is only sent while a game is running |
| Run in the background | To go on with the phone in a pocket. Say no and the game still works while the app is open |
| Bluetooth | To settle catches, and for hot and cold indoors |
| Notifications | For pings, the zone and alarms while the app is away, and before a planned game |
| Microphone | Only while you hold the talk button |
| Camera | Only while you scan a code |
| Install apps (Android) | To update itself |

If join links keep opening a browser on Android, the app's first screen offers the setting that changes it. A hunter's iPhone can only be heard over Bluetooth while the app is open on it. A runner's goes on listening when it is locked.

## Your own apps

The **Ship** workflow builds both apps for your own address, and adds them to your releases. For the Android app to update itself and to open join links, it needs a key of its own.

1. Make a key, and keep the file safe. Whoever has it can make updates for your app.

   ```sh
   keytool -genkeypair -alias skiddadle -storetype PKCS12 -keystore key.p12 -storepass skiddadle -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Your name"
   ```

2. Save what `base64 -w0 key.p12` prints as the GitHub secret `ANDROID_KEY`.
3. Put the SHA-256 fingerprint in `public/.well-known/assetlinks.json`, so that Android trusts your links. This shows it:

   ```sh
   keytool -list -v -keystore key.p12 -storepass skiddadle
   ```

4. Give your app a name of its own, or it cannot be installed beside this one. Change `app.skiddadle` in `android/app/build.gradle` (`applicationId`), `public/.well-known/assetlinks.json` and the Xcode project. The name under its icon is in `android/app/src/main/res/values/strings.xml` and `ios/App/App/Info.plist`.
5. In `android/app/src/main/AndroidManifest.xml`, replace the two extra web addresses with your own, or take them out.

To work on an app itself, open it in Android Studio, or in Xcode on a Mac:

```sh
SERVER_URL=https://skiddadle.your-name.workers.dev npm run android
SERVER_URL=https://skiddadle.your-name.workers.dev npm run ios
```

Google Play does not allow apps that update themselves. Before putting it there, take out the updater in `ShellPlugin.java` and the `REQUEST_INSTALL_PACKAGES` permission. It is strict about `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` too.
