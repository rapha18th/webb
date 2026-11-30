# Webb

A research partner for reporters that keeps every protected source on the reporter's own device.

Webb is a Chrome extension and a dossier viewer. Gemini Nano reads your pages inside Chrome. Names that must stay secret become aliases like `[SOURCE_A]`. Only the scrubbed trail goes to Gemini in the cloud, which finds the contradictions, the gaps and the next checks. Your editor reads the result on the web, with the protected names as black bars, because the names were never sent.

Named after Gary Webb, who followed the paper trail of the CIA-contra cocaine pipeline and paid for it.

**Live viewer:** https://webb-dossier.web.app

## The loop

1. **Capture.** Open the side panel and press *Capture this tab*. Gemini Nano pulls the claims, dates and names from the page on your machine.
2. **Lock.** Pages on `file://`, `localhost` or a mail host are protected automatically. Tick *Protected source* for any other page. On a protected page every person Nano finds goes into the local vault. Emails, phone numbers and IBANs are locked on every page.
3. **Audit.** *Audit in cloud* sends the scrubbed trail to Gemini through Firebase AI Logic. A preflight check scans the exact payload first and blocks the request if any vault name, surname, email or phone number survived.
4. **See the wire.** The *Wire* tab shows what Nano read on the left and the exact JSON that crossed to the cloud on the right.
5. **Rule things out.** Mark a claim as a dead end with a reason. When you land on that page again, or on a page naming the same entity, Webb tells you when and why you dropped it.
6. **Publish.** *Publish dossier* writes the scrubbed trail and the audit to Firestore and opens the hosted link. The editor's *Briefing desk* answers questions on the dossier with Gemini Nano where Chrome has it, and in the cloud where it does not.

Switch the lens to *Work arc* and the same loop tracks your own engineering or research sessions.

## Where each model runs

| Step | Firebase AI Logic mode | What it sees |
| --- | --- | --- |
| Read a protected page | `ONLY_ON_DEVICE` | The full page. Never leaves Chrome. If Nano is missing, the page stays unread. |
| Read a public page | `PREFER_ON_DEVICE` | The public page. Falls back to the cloud only for public pages. |
| Audit the trail | `ONLY_IN_CLOUD` | Aliases and public text, after the preflight check passes. |
| Briefing desk | `PREFER_ON_DEVICE` | The published dossier, which holds no protected names. |

All inference goes through the Firebase AI Logic Web SDK (`firebase/ai`). The scrubbing and the preflight check are plain code in [src/shared/airlock.ts](src/shared/airlock.ts), covered by [test/airlock.test.ts](test/airlock.test.ts).

## Install the extension

You need Chrome 138 or later with Gemini Nano available (see `chrome://on-device-internals`).

```
npm install
npm run build:ext
```

The build reads its Firebase key from `.env.local` (see *Run your own backend*).

Open `chrome://extensions`, turn on Developer mode, choose *Load unpacked* and pick `dist-ext`. Pin Webb and click it to open the side panel. If the Nano badge says *tap to download*, click it once.

`demo/source_memo.html` is a fictional protected memo for trying the loop. Open it from disk so it loads as `file://`, and turn on *Allow access to file URLs* in Webb's details on `chrome://extensions`.

## Run your own backend

Create a Firebase project, enable Firebase AI Logic with the Vertex AI Gemini API, create a Firestore database and a web app. Put the web config in `src/shared/config.ts`. Create two API keys limited to Firebase AI Logic, Firestore and Firebase Installations, and lock the web one to your hosting domain. Put them in `.env.local`:

```
WEBB_EXT_KEY=...
WEBB_WEB_KEY=...
```

Then:

```
npm run build
npx firebase deploy --only hosting,firestore:rules
```

Dossiers are write-once. The rules allow reading a dossier by its 128-bit id and forbid listing, editing and deleting.

## Limits

- The vault matches names as written. A source described without a name ("the records clerk") is not a name, and Webb cannot lock it. Read the Wire tab before you audit.
- Surnames are locked on their own, so a common surname also hides unrelated people who share it. Webb errs toward hiding.
- A dossier link is a secret. Anyone holding it can read the scrubbed dossier.

## License

MIT
