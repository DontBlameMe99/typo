# TypoQuickNote

Android-only local Expo module for the "New note" and "Append note" Quick Settings tiles and the text share target. Expo autolinking finds it in `modules` without a package dependency or config plugin.

`QuickTileService` opens a translucent activity over the keyguard. API 34 and newer use `startActivityAndCollapse(PendingIntent)`, older versions the deprecated `Intent` overload. Both tiles read `typo-vault.json` from the app's files directory, the same selection `src/vault/vault.ts` owns, and show an Unavailable subtitle until a vault is selected, while staying clickable so a tap can open setup (SystemUI gives `STATE_UNAVAILABLE` tiles no click action). The append tile also requires `typo-quick-append.json`, the target written by `src/vault/quick-append-config.ts`. A tap on an unavailable tile opens the main app at the missing setup instead. With no vault it lands on onboarding. With a vault and no quick append target it opens Settings on the Library tab. The route rides the launch intent as a `typo://` data URI that JS consumes through Linking (`src/app/library/setup-route.ts`).

`QuickNoteActivity`, `QuickAppendActivity`, and `ShareTargetActivity` are translucent `ReactActivity` classes that render the components registered in `index.ts`, so they share the app's React host and JS runtime. The share activity is exported for `ACTION_SEND` with `text/plain` and passes `EXTRA_TEXT` as the `text` launch prop. Back and `finish()` close the sheets once the note is written.

Rebuild the Android app after changing this module. Expo Go does not include it.
