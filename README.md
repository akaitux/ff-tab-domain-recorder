# Tab Domain Recorder

Firefox extension based on [Domain Watch 1.2.5 by Omid Korat](https://addons.mozilla.org/firefox/addon/domain-watch-list/). Tab Domain Recorder is distributed under the [MIT License](LICENSE). The bundled domain parser is tldts 7.4.9. Its license is in [vendor/TLDTS-LICENSE](vendor/TLDTS-LICENSE).

## Build locally

Run `make build` with `make` and `zip` installed. The unsigned package is written to `dist/tab-domain-recorder.xpi`.

## Use in Firefox

1. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `dist/tab-domain-recorder.xpi` or `manifest.json`.
2. Grant access to websites in the extension's permissions if Firefox prompts for it. Observing third-party requests requires access to both the page and the requested host.
3. Open **Tab Domain Recorder** in the tab to record and click **Start**. Navigate or reload in that tab. Closing the popup or switching tabs leaves the recording running. Each tab has its own Start and Stop controls.
4. Reopen the popup in the recording tab and click **Stop**. Choose **Hosts** for exact hostnames, **Domains** for grouping by registrable domain, **IPs** for observed server addresses, or **/24** for IPv4 subnet groups. **Copy list** copies the current filtered list, one entry per line. Use **Copy** next to an entry to copy it individually. **Export** writes the current filtered view to CSV, including associated hosts and observed IPs for network views.

Server IPs come from Firefox's `webRequest.onResponseStarted` and `onBeforeRedirect` events, using the existing permissions. No external DNS service or additional requests are used. These are addresses observed during recording, not all DNS records for a domain. A host can have multiple IPs and an IP can serve multiple hosts. Responses without an IP and responses using a proxy are omitted from the IP views. Cached responses contribute only when Firefox reports an IP. IPv6 appears in **IPs** but is excluded from **/24**. A /24 group describes the first three octets of observed IPv4 addresses; it does not mean every address in that subnet was contacted or belongs to the domain.

The network views count responses with an observed IP, while Domains and Hosts count requests at their start. Requests that fail, finish after recording stops, or are still in flight when the background page restarts may have no recorded IP. IPs already collected survive background restarts. Filter network views by IP, subnet, or associated hostname. On phones, the compact counters, full-width filter, and four list selectors occupy separate rows; Copy list is centered on its own footer row, with Export and Clear side by side below it.

Starting a new recording replaces the previous results for that tab. Each recording stops automatically after five minutes. The timer shows elapsed time and freezes when recording stops. The first-party marker uses the current page's domain or, after recording stops, the last page's domain. Closing a tab or ending the browser session clears its results. Statistics stay in Firefox session storage and contain no request paths, query strings, headers, or bodies.

Temporary installation lasts until Firefox restarts. Use Firefox 142 or newer.

## Firefox for Android

The same XPI targets Firefox for Android 142 or newer. After installing it, open the page you want to record and choose **Tab Domain Recorder** from Firefox's **Extensions** menu. Tap **Start**, close the overlay, and continue browsing in that tab. Reopen the overlay to stop recording and copy or export the list.

For regular installation, [submit the XPI to Mozilla for unlisted signing and install the signed file](https://extensionworkshop.com/documentation/publish/install-self-distributed/). For development, use [Mozilla's Android debugging workflow](https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/).

## Local checks

Run `node --test tests/*.test.cjs` to check recording and IP/subnet grouping with mocked Firefox APIs.
