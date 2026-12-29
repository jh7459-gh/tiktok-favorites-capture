# TikTok Favorites Capture

A Chrome extension that reads your TikTok favorites and sends them to your
household library server, which lives on one machine at home.

The server downloads each video, transcribes it, reads the text on screen, and
writes a short summary with a category and a reason you probably saved it. This
extension is only the part that tells it what you saved.

## Installing it

Chrome will not install an extension from a `.zip` unless it comes from the Web
Store, so this one is loaded unpacked. It takes about a minute.

1. Download this repository: **Code → Download ZIP**, then unzip it. Keep the
   folder somewhere you will not delete by accident — Chrome loads the
   extension from that folder every time it starts.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**, top right.
4. Click **Load unpacked** and choose the unzipped folder (the one holding
   `manifest.json`).
5. The extension appears in the toolbar. Pin it so you can find it.

## Pointing it at the library

Open the extension's popup and expand **Library server**.

1. **Library address** — the address the Mac prints when it starts the library,
   for example `192.168.1.20:8765`. Click **Test this address**. Chrome will ask
   permission to reach it; allow it.
2. **Your name** and **PIN** — the ones set up for you on the library. Click
   **Sign in**.

Your PIN is not stored. Signing in exchanges it for a session token that lasts
thirty days; after that the popup asks again.

The library is on the home network only, so captures work when you are at home.
This is not a limitation worth working around: TikTok keeps your favorites list
on its own servers, so a capture made at home already includes everything you
favorited anywhere — at school, on your phone, on someone else's wifi.

## Capturing

Open your TikTok **Favorites** tab, then click the extension.

- **Capture all** — reads your whole favorites list.
- **Capture new** — stops as soon as it reaches a video the library already
  knows about. Much faster once the first full capture is done.

The capture reads TikTok's own favorites API, page by page, as you. It does not
scroll the page or scrape what is rendered, so it does not miss videos that
never loaded. If TikTok's count is higher than the number the API returns, the
popup says so rather than pretending the missing ones were collected.

Videos are downloaded and summarized on the Mac in batches, so a large first
capture takes a while to finish appearing in the library.

## What it can see

- `https://www.tiktok.com/*` — to read the favorites list while you are signed in.
- The library address you enter, and nothing else. It is requested at the moment
  you enter it, not granted up front.

It sends your favorites to your own server. There is no third-party service, no
analytics, and no other network destination in the code.

## Development

```sh
node --test ../tests/test_capture_extension.js
```

After changing any file here, open `chrome://extensions`, click **Reload** on
this extension, then refresh TikTok before capturing again.
