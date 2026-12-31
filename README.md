# Mail and Packages Dashboard Card

A custom Home Assistant dashboard card that brings your mail, carrier deliveries, and individual package tracking together in one place.

![Illustration of the package tracking dashboard with fictional package information](img/package-tracking-example.svg)

## Features

- Carrier summary with USPS, UPS, FedEx, Amazon, Walmart and Home Depot counts and recognizable logos.
- Optional detailed package view: arrivals today, out-for-delivery items, exceptions, pending shipments, Amazon orders and today’s deliveries.
- Automatic discovery of package tracking sensors across multiple mailboxes, with duplicate records combined.
- USPS Informed Delivery images through the integration's authenticated camera or signed image sensor.
- Visual configuration editor, localized update times and bundled assets.
- No additional email access, cloud AI, retailer scraping or tracking-service subscription required.

The card is compatible with the existing [Mail and Packages integration](https://github.com/moralmunky/Home-Assistant-Mail-And-Packages). Individual package details require the optional [package tracking beta](https://github.com/lyonsad/Home-Assistant-Mail-And-Packages/releases/tag/0.6.14-beta.3). Without it, the original summary continues to work.

<!-- ha-marketplace:exclude-start -->
## Installation

[![Open in Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=lyonsad&repository=Home-Assistant-Mail-And-Packages-Custom-Card&category=plugin)

### Home Assistant Marketplace

1. Open **Settings → Marketplace**.
2. Use **Add from link** if this repository is not already listed.
3. Enter `https://github.com/lyonsad/Home-Assistant-Mail-And-Packages-Custom-Card` and select the Dashboard (plugin) category.
4. Install the card using the available release. To try individual package details, select [0.10.0-beta.1](https://github.com/lyonsad/Home-Assistant-Mail-And-Packages-Custom-Card/releases/tag/0.10.0-beta.1).
5. Reload your browser.

Adding a custom repository requires a Marketplace GitHub connection and administrator access. Marketplace is available in Home Assistant 2026.11 and newer. Existing dashboard configurations and resources can be retained; keep only one installed copy of the card. On earlier Home Assistant versions, use your existing custom dashboard repository manager, or install manually below.

### Manual installation

Download the bundled JavaScript from [Releases](https://github.com/lyonsad/Home-Assistant-Mail-And-Packages-Custom-Card/releases), or copy it from `dist/` into `config/www/Home-Assistant-Mail-And-Packages-Custom-Card/`.

In **Settings → Dashboards → Resources**, add this JavaScript module:

```yaml
url: /local/Home-Assistant-Mail-And-Packages-Custom-Card/Home-Assistant-Mail-And-Packages-Custom-Card.js
type: module
```

The editor is included in the main bundle. Do not install the separate editor compatibility stub as another resource. Marketplace normally installs the dashboard resource automatically; YAML-managed resources may require manual registration using the URL shown during installation.
<!-- ha-marketplace:exclude-end -->

## Configure your dashboard

Add **Mail and Packages** using the dashboard's card picker. Select the sensors from your existing integration in the visual editor.

A minimal manually configured card:

```yaml
type: custom:mail-and-packages-card
name: Mail Summary
updated: sensor.mail_updated
details: true
image: false
```

Replace example entity IDs with your own.

### Individual package tracking (optional)

Install the [package tracking integration beta](https://github.com/lyonsad/Home-Assistant-Mail-And-Packages/releases/tag/0.6.14-beta.3). Retain your existing Mail and Packages configuration; do not delete the existing integration entry just to change the installed code. In the integration's **Configure → General settings**, enable **Enable detailed package tracking (local)**. After the integration has scanned your selected mailboxes, the card discovers the compatible **Tracked packages** sensors automatically.

The detailed panel is grouped by:
- Exceptions, out for delivery and ready for pickup
- Arriving today
- In transit or awaiting an ETA
- Amazon orders
- Parcels delivered today and separate Amazon delivery reports today

Dates use the Home Assistant configured timezone. Duplicate tracking records across mailboxes are combined using the newest status evidence and strongest status on ties. Delivered tracking records remain delivered. Amazon entries are order-level, not individual parcels; a delivery notification does not necessarily confirm that every item in an order arrived. Estimates and status are derived from emails, not live carrier queries.

With a compatible registry, the summary counts **tracked active parcels and parcels delivered today** separately from **Amazon active orders and today’s delivery reports**. These are distinct, deduplicated email-derived records, not a complete physical parcel inventory. Older delivered records remain available in the underlying registry for deduplication; the dashboard displays deliveries from the current Home Assistant local day only. Legacy carrier/store counts and delivery-message templates are not used in this view, avoiding conflicts or double-counting with the detailed records. If some registry sensors are unavailable, counts represent known records only; if all are unavailable, counts are unknown.

Tap a carrier tile to filter the detail list (tap it again or select **Clear filter** to show all records). Each tile shows the number of visible tracked parcels and/or orders for that carrier. Its separate ↗ link opens the carrier or retailer's website. Tracking links on individual parcel rows open the corresponding tracking page. An Amazon order row retains its order number and, when it matches the standard 17-digit format, includes **View order** to open Amazon's own order-details page. Amazon may require sign-in; the card does not access your account, fetch pages, or scrape order details.

The **Show delivered today** switch hides delivered rows from both the detail list and carrier tiles, while the summary retains their registry counts. Mail remains separate from parcel counts.

The visual editor provides these optional settings:

```yaml
package_details: true              # default: discover compatible sensors
show_recently_delivered: true      # default: show today’s delivered records
# package_registry: sensor.mailbox_package_registry  # optional: restrict to one mailbox
```

Set `package_details: false` to retain the original legacy summary-only card. Without a compatible registry, the card also uses the original summary and its configured legacy sensors. An explicitly selected registry that becomes unavailable is shown as unavailable, not as zero deliveries.

### Walmart and Home Depot

Enable the relevant package sensors in your integration and select them in the editor, or set:

```yaml
walmart_packages: sensor.mail_walmart_packages
home_depot_packages: sensor.mail_home_depot_packages
```

Leave an optional store field unset to omit it. These legacy sensors are used in summary-only mode or when no package registry is present. With a package registry, Walmart and Home Depot are shown only if a retained record has an associated merchant domain belonging to that retailer. These optional retailer tiles overlap carrier tiles; they are filters, not additional parcels to add to a total.

### USPS mail images

Prefer the integration's authenticated USPS camera or signed image URL sensor. Select the camera or sensor in the visual editor. Current Mail and Packages versions use private storage and authenticated image views. The card also supports older local image URLs, but do not put private mail scans in `www/` or disable image security. See the [secure image guide](https://github.com/moralmunky/Home-Assistant-Mail-And-Packages/wiki/USPS-Informed-Delivery-Image).

### Custom delivery message

The optional delivery message is a user-defined [template sensor](https://www.home-assistant.io/integrations/template/), rather than a sensor supplied by the integration. See the [example templates](https://github.com/moralmunky/Home-Assistant-Mail-And-Packages/wiki/Example-Automations-and-Templates#post-0115).

## Privacy

The card uses data already available to Home Assistant, including the compatible registry's `source: email_notifications` and `packages` attributes. Merchant and shipment descriptions are rendered as plain text. Tracking links are restricted to supported official HTTPS carrier hosts. All carrier assets are bundled; no external image host, credentials or additional API keys are needed. Existing mail-image behavior is unchanged.

Keep package details, tracking numbers and mail images off guest and public dashboards.

## Development

Requires Node.js 20.19 or newer and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

Edit source under `src/` and commit source, lockfile, tests and generated `dist/` files together. Attach the main built JS module to a GitHub release using the exact filename in the repository's `hacs.json` Marketplace metadata. The editor-only bundle remains a compatibility entry point.

CI checks the compiled bundle, rendering, editor changes, relevant entity updates, missing entities, image recovery, and Marketplace metadata. Prereleases are for testing. Marketplace validation intentionally excludes the unresolved license check for this custom repository. A full release and validation without exclusions are required before default-catalog eligibility.

See the Home Assistant [dashboard packaging guide](https://contributors.home-assistant.io/marketplace/guides/dashboard/), [validation reference](https://contributors.home-assistant.io/marketplace/reference/validation/) and [catalog requirements](https://contributors.home-assistant.io/marketplace/guides/catalog/).

## Credits and support

Based on the [original Mail and Packages custom card](https://github.com/moralmunky/Home-Assistant-Mail-And-Packages-Custom-Card), maintained separately. Thanks to [@catongates](https://github.com/catongates) for [PR #1](https://github.com/lyonsad/Home-Assistant-Mail-And-Packages-Custom-Card/pull/1), suggesting the localized Checked timestamp and editor version correction.

Carrier names and logos identify services only; their respective owners retain their rights. USPS, UPS, FedEx and Amazon assets come from the original card; Walmart uses its [official Spark](https://brandcenter.walmart.com/brand/brand-identity/spark) and Home Depot its [official logo](https://corporate.homedepot.com/media/home-depot-logojpg). This is an independent community project, not an official Home Assistant or carrier product. The original repository and this fork do not currently publish an express source-code license. An original-author-approved open source license is needed before default Marketplace catalog eligibility.

For issues with this fork, include your Home Assistant version, card version and redacted configuration. Never include real tracking or order numbers, mailbox addresses, mail images, credentials or tokens.
