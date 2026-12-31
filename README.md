# Home-Assistant-Mail-And-Packages-Custom-Card
A community-maintained Home Assistant dashboard card for Mail and Packages sensors, including carrier totals, email-derived package tracking, and mail images. It is not an official Home Assistant product or carrier service.

![Illustration using fictional package information](img/package-tracking-example.svg)

<!-- ha-marketplace:exclude-start -->
## Installation
[![Open in Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=lyonsad&repository=Home-Assistant-Mail-And-Packages-Custom-Card&category=plugin)

### Home Assistant 2026.11 and newer

Go to **Settings > Marketplace**. If this repository is not already listed, use
**Add from link**, enter `https://github.com/lyonsad/Home-Assistant-Mail-And-Packages-Custom-Card`
and select Dashboard (plugin). Adding a custom repository requires a Marketplace GitHub connection
and administrator access. Install the card and reload the browser. HACS installations and
resources migrate to Marketplace when Home Assistant upgrades to 2026.11.

### Legacy HACS (before Home Assistant 2026.11)

In HACS, add the same URL as a custom repository of type Dashboard/Frontend (Lovelace),
then install the card and reload the dashboard. Keep only one version of the card installed.

### Manual installation

Copy the main bundled file from `dist/Home-Assistant-Mail-And-Packages-Custom-Card.js`
to `config/www/Home-Assistant-Mail-And-Packages-Custom-Card/`. The editor is already included.
The editor-only file remains a compatibility stub for older manual installations and
does not need a separate dashboard resource.

In **Settings > Dashboards > Resources**, add a JavaScript module:

```yaml
url: /local/Home-Assistant-Mail-And-Packages-Custom-Card/Home-Assistant-Mail-And-Packages-Custom-Card.js
type: module
```

With Marketplace, the resource is normally installed automatically; YAML-managed dashboard
resources must instead be added manually using the URL shown by the installation dialog.

<!-- ha-marketplace:exclude-end -->

## Card Configuration

Choose **Mail and Packages** in the dashboard card picker, or add a manual card using the YAML below. Replace the example updated sensor with your actual entity ID.
```
type: 'custom:mail-and-packages-card'
name: Mail Summary
updated: sensor.mail_updated
details: true
image: false
```
Switch to the visual editor and complete the setup by assigning the sensors you have enabled in the [Mail and Packages integration](https://github.com/moralmunky/Home-Assistant-Mail-And-Packages).

#### Walmart and Home Depot
Enable the Walmart and Home Depot package sensors in the integration, then select them in the card's visual editor. You can also add these optional fields to your card YAML (use your actual entity IDs):

```yaml
walmart_packages: sensor.mail_walmart_packages
home_depot_packages: sensor.mail_home_depot_packages
```

Each configured sensor displays a service logo, count, and link to the store's order history alongside the existing carriers. Leave a field unset to omit that store.

#### Detailed package tracking (optional)

The [detailed package tracking integration beta](https://github.com/lyonsad/Home-Assistant-Mail-And-Packages/releases/tag/0.6.14-beta.1) exposes a package registry sensor
for each configured mailbox. The card automatically discovers compatible registry sensors
and combines their records, without changing the existing counts, carrier logos, mail images,
or camera configuration. Upstream installations without the new sensor continue to show
the original summary.

The extra panel is divided into exceptions/out for delivery/ready for pickup, arriving today,
in transit or pending ETA, Amazon orders, and recently delivered. The panel uses the Home
Assistant configured timezone to identify today's estimated delivery date. Duplicate IDs
from multiple mailboxes are merged using the latest status date and strongest status on a tie;
delivered tracking records remain delivered. For Amazon order-level records, a newer shipment notification may supersede a previous delivery notification, because an order can contain multiple shipments. Estimates, exceptions and statuses are derived from email
notifications, not live carrier queries. Amazon order-level records are shown as orders,
not individual parcels; a reported delivery is not a confirmation that every item was delivered.

The visual editor includes two switches and an optional registry sensor field. YAML equivalents:

```yaml
package_details: true                # default; automatically discovers compatible sensors
show_recently_delivered: true        # default; false hides delivered records
# package_registry: sensor.mailbox_package_registry  # optional: restrict to this one mailbox
```

Set `package_details: false` to keep a summary-only card, or leave registry unset to include
all mailboxes. An unavailable registry is reported rather than interpreted as zero deliveries.
Do not display tracking numbers or order details on public or guest dashboards.

The card reads the registry attributes `source: email_notifications` and `packages` from
Home Assistant. The `packages` array contains active and delivered records, including order-level
records. It renders notification descriptions and merchant names as plain text and only makes
tracking links clickable for official HTTPS carrier hosts. All carrier assets are local/bundled;
no mail account credentials, new external services, or tracking API keys are required.
Existing mail-image behavior is unchanged.

#### USPS Mail Image Display

Prefer the existing integration's authenticated USPS camera entity or its
signed image URL sensor. Select that sensor/camera in the card's visual editor.
Current Mail and Packages versions keep images in entry-scoped private storage,
and Home Assistant authenticates the camera/image view. The card can continue
to render an older local image URL, but do not put private mail scans in
`www/` or disable image security just to use this card. See the
[upstream secure image guide](https://github.com/moralmunky/Home-Assistant-Mail-And-Packages/wiki/USPS-Informed-Delivery-Image).

#### Delivery Message Sensor
The delivery message sensor, `sensor.mail_delieveries`, is not created by the [Mail and Packages Integration](https://github.com/moralmunky/Home-Assistant-Mail-And-Packages/wiki/Example-Automations-and-Templates#post-0115). You must create a [template sensor](https://www.home-assistant.io/integrations/template/). This is left out of the integration on purpose so they can customize as they see fit.



## Maintaining this fork

This fork preserves the original summary layout and adds Walmart and Home Depot counts and optional detailed package tracking. Marketplace and legacy HACS install the same built JavaScript module. Lit is bundled locally; no external script host is required.

Development requires Node.js 20.19 or newer and pnpm. Edit the files in `src/`, then run:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

Commit the source, lockfile, tests, and generated `dist/` files together. To publish a release, attach the main built JS file as a release asset, using the exact name in `hacs.json`. The GitHub build-and-test workflow checks the compiled bundle, and Marketplace validation checks repository metadata. A prerelease is for testing. The validation workflow checks the other Marketplace requirements for this custom fork, explicitly omitting only the unresolved license check. A published full release and passing validation without exclusions are required for the Marketplace default catalog; this is not a catalog submission. The editor is included in the main bundle; the editor file in `dist/` remains a compatibility entry point. Tests cover rendering, editor changes, relevant entity updates, missing entities, image recovery, and the actual bundled Lit renderer.

Carrier rows use bundled service logos; Mail uses a white mailbox icon on a matching blue square badge. Logos are included in the card bundle, so no external image requests or separate resource setup are needed. USPS, UPS, FedEx, and Amazon assets come from the existing custom card. Walmart uses its [official Spark](https://brandcenter.walmart.com/brand/brand-identity/spark), and Home Depot uses its [official logo](https://corporate.homedepot.com/media/home-depot-logojpg).

## Maintenance and attribution

The original [Mail and Packages custom card](https://github.com/moralmunky/Home-Assistant-Mail-And-Packages-Custom-Card)
is maintained separately. Thanks to [@catongates](https://github.com/catongates) for [PR #1](https://github.com/lyonsad/Home-Assistant-Mail-And-Packages-Custom-Card/pull/1), which suggested the localized Checked timestamp and editor version correction. The card uses third-party carrier names and artwork only to identify the services; their
respective owners retain their rights. No affiliation or endorsement is claimed. The upstream card and this fork do
not currently publish an express source-code license; an original-author-approved open source license is required
before this fork is eligible for the default Marketplace catalog.

For problems with this fork, open an issue with your Home Assistant version, card version, and redacted configuration.
Never include real tracking or order identifiers, mailbox addresses, mail images, API tokens, or credentials.

Marketplace publishing references:
[Dashboard packaging](https://contributors.home-assistant.io/marketplace/guides/dashboard/),
[validation checks](https://contributors.home-assistant.io/marketplace/reference/validation/),
and [catalog eligibility](https://contributors.home-assistant.io/marketplace/guides/catalog/).
