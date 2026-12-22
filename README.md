# Paycheck Budget for iPhone

The same app as the desktop version, packaged as a Home Screen web app. It needs no Mac, no App Store, and no Apple developer account.

## Put it on your iPhone

1. Open the app's web address in **Safari** on your iPhone. It must be Safari, not Chrome.
2. Tap the **Share** button (the square with an up arrow).
3. Scroll down and tap **Add to Home Screen**, then **Add**.
4. Open it from the new **Budget** icon. It runs full screen and works offline.

## Automatic budgets

Each category has a percentage of the paycheck. Enter a paycheck and every budget fills in. Change the percentages in **Edit categories**, or type a dollar amount to keep a category fixed.

## About your data

- Your budget is stored on the phone. If you turn on sync, it's also saved to your own private GitHub repo, and nowhere else. The public site only serves the app's files.
- To sync with the desktop app, tap "Sync is off · set up" and enter the same repo and token you used on the computer. The token is stored only on this phone.
- Always open it from the Home Screen icon, because Safari tabs keep their own separate data.

## Shared code

`app.js`, `sync.js` and most of `styles.css` are copies from the desktop app's `src/renderer/`. Change them there, then copy them over.

## Updating

After changing files, bump `VERSION` in `sw.js` and publish again. The phone picks up the update the next time the app is opened online.
