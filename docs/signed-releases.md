# Signed Chromium releases

The signed `.crx` is optional. Only its copy of the Chromium manifest has an `update_url`. The browser checks for a higher version and verifies the signature before installing it. There is no updater in Lapwing. The unpacked folder and both ZIPs are unchanged.

## Browser check

Tested on **Debian 13 (arm64)** with **Chromium 156.0.8078.159** and **Vivaldi 8.3.4191.64**. In fresh profiles, both installed a signed 1.0.0 test build and updated it to a signed 1.0.1 test build. Both kept the same extension ID, the Low intensity setting and a site on Guard's allowlist.

This used a disposable key and a local HTTPS server reproducing GitHub's redirects. The browser's own update check was triggered manually, rather than waiting for its timer. These were test builds, not official releases.

The live feed was tested with the release of 1.0.1, in Chromium 159 on macOS. After a restart, the browser updated a signed 1.0.0 test package to the published 1.0.1 by itself. All settings were kept.

Earlier test packages, signed in the same format but with another feed address, updated themselves after a browser restart in Chrome 159, Brave 159 and Chromium 156 on Debian 13 and in Chromium 159 on macOS. All settings were kept. On macOS, Chrome 159 and Brave 159 turned the package off. Windows and Edge haven't been tested. [Chrome restricts off-store installation](https://developer.chrome.com/docs/extensions/how-to/distribute/host-on-linux); the ZIP remains available.

To check a real release, install the previous CRX from the Extensions page in a fresh profile with Developer mode on. Change a setting and add a site to Guard's allowlist. Close Lapwing's pages. Once the new release is **Latest**, use **Update** on the Extensions page. Verify the version, ID and both settings without reinstalling.

## Set up signing once

Only the maintainer needs the signing key. **Keep a secure backup outside the checkout.** A different key gives the extension a different ID and can't update existing installations. The official releases have the ID `kajackcpjfinhmcpioijnlbecdffddmo`. Never put a key in `extension/`, `dist/`, a release or a pull request.

Use the existing project key if there is one. Otherwise, to make an RSA key once, from the repository root:

```sh
(umask 077; set -C; openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 > "$HOME/lapwing-signing.pem")
```

Build locally to see the public extension ID. The command reads the unencrypted PEM from standard input and prints the ID, not the key.

```sh
npm run build:crx < "$HOME/lapwing-signing.pem"
```

For GitHub Actions, create a [protected environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) named `crx-signing`. Restrict it to `main` and require approval where available. In that environment set:

- **Secret** `CRX_PRIVATE_KEY`: the full PEM, including its header, footer and line breaks.
- **Variable** `CRX_EXTENSION_ID`: the ID printed above. The workflow refuses a missing key or ID and stops if the key changes.

## Prepare each release

1. Increase `version` in `extension/manifest.json` and `package.json` together. Review the changes on `main`, including the build scripts, before allowing access to the key.
2. Run **Draft signed release** on `main` (`gh workflow run release.yml --ref main`). The workflow checks the code and creates a draft at that commit for the new tag `v<version>`. Don't create the tag separately.
3. Review the draft and add the release notes. Check that it has `lapwing-chrome-<version>.zip`, `lapwing-firefox-<version>.zip`, `lapwing-chrome-<version>.crx`, `update.xml` and `SHA256SUMS.txt`. Publish it as **Latest** only when complete. On a repository with immutable releases the assets can't be fixed in place after publication.

GitHub's [latest asset link](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases) serves the feed at `https://github.com/aslmylmz/lapwing/releases/latest/download/update.xml`. The XML points to the CRX under its exact version tag. No Pages site or separate deployment is needed. **Every release marked Latest must include the feed and CRX** or update checks will stop working.

To sign offline instead, run the local build above with `CRX_EXTENSION_ID` set to the expected ID. Attach the same files from `dist/` to a draft for the matching tag and generate checksums for both ZIPs, the CRX and the XML before publishing. Forks must set `GITHUB_REPOSITORY=owner/repo` for local builds; Actions supplies it automatically.
