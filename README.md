# Paycheck Budget for iPhone

The same app as the desktop version, packaged as a Home Screen web app. It needs no Mac, no App Store, and no Apple developer account.

## Put it on your iPhone

1. Open the app's web address in **Safari** on your iPhone. It must be Safari, not Chrome.
2. Tap the **Share** button (the square with an up arrow).
3. Scroll down and tap **Add to Home Screen**, then **Add**.
4. Open it from the new **Budget** icon. It runs full screen and works offline.

## About your data

- Everything is stored on the phone only. Nothing is sent anywhere, and the web host only serves the app's files.
- The phone and the desktop app keep separate budgets; they don't sync.
- Always open it from the Home Screen icon, because Safari tabs keep their own separate data.

## Updating

After changing files, bump `VERSION` in `sw.js` and publish again. The phone picks up the update the next time the app is opened online.
