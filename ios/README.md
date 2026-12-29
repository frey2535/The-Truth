# The Truth for iOS

The Xcode project bundles the Vite app and its stored Scripture and reference texts. It targets iPhone and iPad and opens directly into The Truth. Reading and local accounts work without the published website. Google web sign-in, browser install prompts, and the website's install-event reporting are disabled in the iOS build.

## Build and run

Use Node.js 22 or later and Xcode 26 or later on a Mac. From the repository root:

```sh
npm ci
npm run ios:sync
npm run ios:open
```

Run the `App` scheme on an iPhone or iPad simulator. Run `npm run ios:sync` again after changing the web app. Generated web content lives in `ios/App/App/public`.

The iOS GitHub Actions workflow compiles the app with signing disabled and checks that the compiled app contains the reader and corpus.

## Archive for TestFlight

The target uses bundle ID `com.currentflow.thetruth`, Apple team `MK869N452A`, marketing version `1.0.0`, and build number `1`. In Xcode, sign in with an Apple Developer account on that team. Check automatic signing under **Signing & Capabilities**. Select **Any iOS Device**, then choose **Product → Archive**. In Organizer, select **Distribute App → App Store Connect** to upload the archive to [The Truth in App Store Connect](https://appstoreconnect.apple.com/apps/6842640851/distribution/ios/version/inflight). Increase the build number before uploading a replacement.

Before submission, use a signed device build to check offline reading and search, local account creation and removal, chapter audio, and the layouts on iPhone and iPad. Use the shipped corpus and the release build's data flows to complete the content rights and App Privacy declarations.
