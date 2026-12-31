import { registryEntities, packageGroups, registrySummary, filterRecords, amazonOrderUrl, localToday } from './package-registry.js';
import { CARRIER_LOGOS } from './carrier-logos.js';
import { LitElement, html } from 'lit';
import './Home-Assistant-Mail-And-Packages-Custom-Card-editor.js';

const curDatetime = new Date();

const datetime = curDatetime.getMonth().toString() + curDatetime.getDate().toString() + curDatetime.getFullYear().toString() + curDatetime.getHours().toString() + curDatetime.getMinutes().toString();

const fireEvent = (node, type, detail, options) => {
    options = options || {};
    detail = detail === null || detail === undefined ? {} : detail;
    const event = new Event(type, {
        bubbles: options.bubbles === undefined ? true : options.bubbles,
        cancelable: Boolean(options.cancelable),
        composed: options.composed === undefined ? true : options.composed
    });
    event.detail = detail;
    node.dispatchEvent(event);
    return event;
};

function hasConfigOrEntityChanged(element, changedProps) {
    if (changedProps.has("_config") || changedProps.has("_packageFilter")) {
        return true;
    }
    if (!changedProps.has("hass")) {
        return false;
    }
    const previous = changedProps.get("hass");
    if (!previous || !element.hass || !element._config) {
        return true;
    }
    if (previous.language !== element.hass.language ||
        previous.selectedLanguage !== element.hass.selectedLanguage ||
        previous.themes !== element.hass.themes) {
        return true;
    }
    if (element._registryDay && element._registryDay !== localToday(new Date(), element.hass.config?.time_zone)) {
        return true;
    }
    const entityKeys = [
        "updated", "deliveries_message", "packages_delivered", "packages_in_transit",
        "fedex_packages", "ups_packages", "usps_packages", "amazon_packages",
        "walmart_packages", "home_depot_packages", "usps_mail", "gif_sensor", "camera_entity"
    ];
    const previousRegistries = registryEntities(previous, element._config, element._knownRegistryIds);
    const currentRegistries = registryEntities(element.hass, element._config, previousRegistries);
    if (previousRegistries.length !== currentRegistries.length ||
        currentRegistries.some(id => previous.states[id] !== element.hass.states[id]) ||
        previous.config?.time_zone !== element.hass.config?.time_zone) {
        return true;
    }
    return entityKeys.some((key) => {
        const entityId = element._config[key];
        return entityId && previous.states[entityId] !== element.hass.states[entityId];
    });
}

class MailAndPackagesCard extends LitElement {
    static get properties() {
        return {
            _config: {},
            _packageFilter: {state: true},
            hass: {}
        };
    }

    static async getConfigElement() {
        return document.createElement("mail-and-packages-card-editor");
    }

    static getStubConfig(hass) {
        const sensors = Object.keys(hass?.states || {});
        const updated = sensors.find(id => id === 'sensor.mail_updated') ||
            sensors.find(id => id.startsWith('sensor.') && id.endsWith('_mail_updated'));
        return { updated: updated || 'sensor.mail_updated', name: 'Mail Summary', image: false };
    }

    setConfig(config) {
        if (!config.updated) {
            throw new Error("The sensor sensor.mail_updated is not found or not defined in lovelace.");
        }
        this._config = config;
        this._packageFilter = undefined;
    }

    shouldUpdate(changedProps) {
        return hasConfigOrEntityChanged(this, changedProps);
    }

    render() {
        if (!this._config || !this.hass) {
            return html ``;
        }

        this.numberElements = 0;

        const stateObj = this.hass.states[this._config.updated];

        if (!stateObj) {
            return html `
        <style>
          .not-found {
            flex: 1;
            background-color: yellow;
            padding: 8px;
          }
        </style>
        <ha-card>
          <div class="not-found">
            Entity not available: ${this._config.updated}
          </div>
        </ha-card>
      `;
        }

        this._knownRegistryIds = registryEntities(this.hass, this._config, this._knownRegistryIds);
        const registry = packageGroups(this.hass, this._config, new Date(), this._knownRegistryIds);
        this._registryDay = registry?.today;
        return html `
      ${this.renderStyle()}
      <ha-card @click="${this._handleClick}">
        ${this._config.details !== false ? (registry ? this.renderRegistrySummary(registry) : this.renderDetails(stateObj)) : ""}
        ${this.renderPackages(registry)}
        ${this._config.image !== false ? this.renderImage(stateObj) : ""}
        ${this._config.camera !== false ? this.renderCamera(stateObj) : ""}
        <span class="usps_update">V 0.10.0-beta.4 Checked: ${typeof this.hass.formatEntityState === "function" ? this.hass.formatEntityState(stateObj) : stateObj.state}</span>
      </ha-card>
    `;
    }

    renderDetails(stateObj) {
        const deliveries_message = this._config.deliveries_message ? this.hass.states[this._config.deliveries_message]?.state ?? 'unavailable' : false;
        const packages_delivered = this._config.packages_delivered ? this.hass.states[this._config.packages_delivered]?.state ?? 'unavailable' : false;
        const packages_in_transit = this._config.packages_in_transit ? this.hass.states[this._config.packages_in_transit]?.state ?? 'unavailable' : false;
        const fedex_packages = this._config.fedex_packages ? this.hass.states[this._config.fedex_packages]?.state ?? 'unavailable' : false;
        const ups_packages = this._config.ups_packages ? this.hass.states[this._config.ups_packages]?.state ?? 'unavailable' : false;
        const usps_packages = this._config.usps_packages ? this.hass.states[this._config.usps_packages]?.state ?? 'unavailable' : false;
        const amazon_packages = this._config.amazon_packages ? this.hass.states[this._config.amazon_packages]?.state ?? 'unavailable' : false;
        const walmart_packages = this._config.walmart_packages ? this.hass.states[this._config.walmart_packages]?.state ?? 'unavailable' : false;
        const home_depot_packages = this._config.home_depot_packages ? this.hass.states[this._config.home_depot_packages]?.state ?? 'unavailable' : false;
        const usps_mail = this._config.usps_mail ? this.hass.states[this._config.usps_mail]?.state ?? 'unavailable' : false;
        
        const mail_icon = usps_mail > 0 ? 'mailbox-open-up' : 'mailbox-outline';
 
        this.numberElements++;

        return html `
      <div class="details">

    ${this._config.name
    ? html`
    <div class="title"> ${this._config.name} </div>
    `
    : ""}

    <br>
    <ul class="items space-evenly">
    ${packages_delivered
    ? html`
    <li><span class="mail-ha-icon"><ha-icon icon="mdi:package"></ha-icon>
        </span>Deliveries: ${packages_delivered}</li>
    `
    : ""}
    ${packages_in_transit
    ? html`
    <li><span class="mail-ha-icon"><ha-icon icon="mdi:truck-delivery"></ha-icon>
    </span>In Transit: ${packages_in_transit}</li>
    `
    : ""}
    </ul>
    ${deliveries_message
    ? html`
    <p>${deliveries_message}</p>
    `
    : ""}
    <ul class="items space-center">
    ${usps_mail
        ? html`
        <li class="item"><span class="mail-ha-icon">
        <span class="mail-badge"><ha-icon icon="mdi:${mail_icon}"></ha-icon></span>
        </span><a href="https://informeddelivery.usps.com/" title="Open the USPS Informed Delivery site" target="_blank"><span class="no-break">Mail: ${usps_mail}</span></a></li>
            `
            : ""}
    ${usps_packages
        ? html`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.usps} alt="USPS logo" width="24" height="24">
            </span><a href="https://informeddelivery.usps.com/" title="Open the USPS Informed Delivery site" target="_blank"><span class="no-break">USPS: ${usps_packages}</span></a></li>
            `
            : ""}
    ${ups_packages
    ? html`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.ups} alt="UPS logo" width="24" height="24">
            </span><a href="https://www.ups.com/us/en/track/ups-my-choice" title="Open the UPS MyChoice site" target="_blank"><span class="no-break">UPS: ${ups_packages}</span></a></li>
        `
        : ""}
        ${fedex_packages
        ? html`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.fedex} alt="FedEx logo" width="24" height="24">
            </span><a href="https://www.fedex.com/en-us/tracking.html" title="Open the Fedex site" target="_blank"><span class="no-break">Fedex: ${fedex_packages}</span></a></li>
            `
            : ""}
    ${amazon_packages
    ? html`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.amazon} alt="Amazon logo" width="24" height="24">
            </span><a href="https://www.amazon.com/gp/css/order-history/" title="Open the Amazon site" target="_blank"><span class="no-break">Amazon: ${amazon_packages}</span></a></li>
            `
            : ""}
    ${walmart_packages !== false
    ? html`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.walmart} alt="Walmart logo" width="24" height="24">
            </span><a href="https://www.walmart.com/orders" title="Open the Walmart site" target="_blank"><span class="no-break">Walmart: ${walmart_packages}</span></a></li>
            `
            : ""}
    ${home_depot_packages !== false
    ? html`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.home_depot} alt="Home Depot logo" width="24" height="24">
            </span><a href="https://www.homedepot.com/myaccount/purchase-history" title="Open the Home Depot site" target="_blank"><span class="no-break">Home Depot: ${home_depot_packages}</span></a></li>
            `
            : ""}
    </ul>
    </div>
    `;
    }

    // Registry numbers are explicitly observed records, never totals inferred
    // from legacy email count sensors. Retailer tiles overlap carrier tiles.
    renderRegistrySummary(registry) {
        const {groups, available, total} = registry;
        const counts = registrySummary(groups);
        const partial = available < total;
        const mail = this._config.usps_mail ? this.hass.states[this._config.usps_mail]?.state ?? 'unavailable' : undefined;
        const visible = this._config.show_recently_delivered === false
            ? Object.entries(groups).filter(([key]) => key !== 'delivered').flatMap(([, records]) => records)
            : Object.values(groups).flat();
        const carriers = [
            ['usps', 'USPS', 'https://informeddelivery.usps.com/'],
            ['ups', 'UPS', 'https://www.ups.com/us/en/track/ups-my-choice'],
            ['fedex', 'FedEx', 'https://www.fedex.com/en-us/tracking.html'],
            ['amazon', 'Amazon', 'https://www.amazon.com/gp/css/order-history/'],
            ['dhl', 'DHL', 'https://www.dhl.com/'],
            ['ontrac', 'OnTrac', 'https://www.ontrac.com/'],
            ['walmart', 'Walmart', 'https://www.walmart.com/orders'],
            ['home_depot', 'Home Depot', 'https://www.homedepot.com/myaccount/purchase-history']
        ];
        return html`
        <div class="details">
            ${this._config.name ? html`<div class="title">${this._config.name}</div>` : ''}
            ${available ? html`
            <div class="summary-grid">
                <div><span>Tracked parcels active</span><strong>${counts.activeParcels}</strong></div>
                <div><span>Tracked parcels delivered today</span><strong>${counts.deliveredParcels}</strong></div>
                <div><span>Amazon orders active</span><strong>${counts.activeOrders}</strong></div>
                <div><span>Amazon delivery reports today</span><strong>${counts.orderDeliveries}</strong></div>
            </div>
            ${partial ? html`<p class="registry-note">Known records only · Some mailboxes unavailable.</p>` : ''}`
            : html`<p class="registry-note">Package tracking unavailable; counts not known.</p>`}
            <div class="registry-tiles" @click=${event => event.stopPropagation()}>
                ${mail !== undefined ? html`
                <a class="registry-mail" href="https://informeddelivery.usps.com/" target="_blank" rel="noopener noreferrer">
                    <span class="mail-badge"><ha-icon icon="mdi:${mail > 0 ? 'mailbox-open-up' : 'mailbox-outline'}"></ha-icon></span>
                    Mail: ${mail}
                </a>` : ''}
                ${available ? carriers.map(([key,label,url]) => {
                    const records = filterRecords(visible, key);
                    if (!records.length) return '';
                    const tracking = records.filter(record => record.kind === 'tracking').length;
                    const orders = records.length - tracking;
                    const detail = [tracking ? tracking + (tracking === 1 ? ' parcel' : ' parcels') : '',
                        orders ? orders + (orders === 1 ? ' order' : ' orders') : ''].filter(Boolean).join(' · ');
                    return html`
                    <div class="registry-tile">
                        <button class="registry-filter" type="button"
                            aria-pressed=${String(this._packageFilter === key)}
                            aria-label=${'Filter details: ' + label + ', ' + detail}
                            @click=${() => this.togglePackageFilter(key)}>
                            ${CARRIER_LOGOS[key] ? html`<img class="carrier-logo" src=${CARRIER_LOGOS[key]} alt="" width="24" height="24">`
                                : html`<ha-icon icon="mdi:package-variant-closed"></ha-icon>`}
                            <span><strong>${label}</strong><small>${detail}</small></span>
                        </button>
                        <a class="registry-site" href=${url} target="_blank" rel="noopener noreferrer"
                            title=${'Open ' + label + ' website'} aria-label=${'Open ' + label + ' website'}>↗</a>
                    </div>`;
                }) : ''}
            </div>
            ${available && this._config.show_recently_delivered === false ? html`<small class="registry-note">Delivered rows are hidden from the detail list and carrier tiles.</small>` : ''}
        </div>`;
    }

    togglePackageFilter(key) {
        this._packageFilter = this._packageFilter === key ? undefined : key;
    }

    renderPackages(result) {
        if (!result) return "";
        const {groups, available, total, today} = result;
        const sections = [
            ['Needs attention / out for delivery', groups.attention],
            ['Arriving today', groups.today],
            ['In transit / ETA pending', groups.transit],
            ['Amazon orders', groups.orders],
            ['Delivered today', this._config.show_recently_delivered !== false ? groups.delivered.filter(r => r.kind === 'tracking') : []],
            ['Amazon delivery reports today', this._config.show_recently_delivered !== false ? groups.delivered.filter(r => r.kind === 'order') : []]
        ].map(([label, records]) => [label, filterRecords(records, this._packageFilter)]);
        const filterLabel = {
            usps:'USPS', ups:'UPS', fedex:'FedEx', amazon:'Amazon', dhl:'DHL',
            ontrac:'OnTrac', walmart:'Walmart', home_depot:'Home Depot'
        }[this._packageFilter];
        const displayed = sections.flatMap(([, records]) => records);
        const tracking = displayed.filter(record => record.kind === 'tracking').length;
        const orders = displayed.length - tracking;
        return html`
        <section class="package-registry" aria-label="Package tracking details" @click=${event => event.stopPropagation()}>
            <div class="registry-heading">
                <div>
                    <h2>Package tracking${filterLabel ? ' · ' + filterLabel : ''}</h2>
                </div>
                ${available ? html`<span class="registry-count">${tracking} shown ${tracking === 1 ? 'parcel' : 'parcels'} · ${orders} ${orders === 1 ? 'order' : 'orders'}</span>` : ''}
                ${filterLabel ? html`<button class="registry-clear" type="button" @click=${() => this.togglePackageFilter(this._packageFilter)}>Clear filter</button>` : ''}
            </div>
            ${available < total ? html`<p class="registry-note">${available === 0 ? 'Package tracking unavailable.' : 'Some mailbox tracking data is unavailable.'}</p>` : ''}
            ${available && !displayed.length
                ? html`<p class="registry-note">${filterLabel ? 'No matching tracked packages or orders.' : 'No tracked packages or orders.'}</p>` : ''}
            ${sections.map(([label, records]) => records.length ? html`
                <div class="registry-section">
                    <h3>${label}<span>${records.length}</span></h3>
                    <ul class="registry-list">
                        ${records.map(record => this.renderPackage(record, today))}
                    </ul>
                </div>
            ` : '')}
        </section>`;
    }

    renderPackage(record, today) {
        const logo = CARRIER_LOGOS[record.carrier];
        const eta = record.eta === today ? 'Today' : record.eta;
        const orderUrl = amazonOrderUrl(record);
        return html`
        <li class="registry-item ${record.exception ? 'registry-exception' : ''}">
            <div class="registry-carrier">
                ${logo ? html`<img class="carrier-logo" src=${logo} alt="" width="24" height="24">`
                    : html`<ha-icon icon="mdi:package-variant-closed"></ha-icon>`}
            </div>
            <div class="registry-description">
                <div class="registry-primary">
                    <strong>${record.carrierLabel}${record.kind === 'order' ? ' order' : ''}</strong>
                    ${record.merchant && record.merchant.toLowerCase() !== record.carrierLabel.toLowerCase() ? html`<span> · ${record.merchant}</span>` : ''}
                </div>
                ${record.description ? html`<div class="registry-description-text">${record.description}</div>` : ''}
                <div class="registry-identifier">
                    ${record.kind === 'tracking' ? 'Tracking: ' : 'Order: '}
                    ${record.kind === 'tracking' && record.tracking_url ? html`<a href=${record.tracking_url} target="_blank" rel="noopener noreferrer">${record.identifier}</a>` : record.identifier}
                    ${orderUrl ? html`<a class="registry-order-link" href=${orderUrl} target="_blank" rel="noopener noreferrer">View order ↗</a>` : ''}
                </div>
            </div>
            <div class="registry-meta">
                <span class="registry-status">${record.exception ? 'Exception · ' : ''}${record.statusLabel}</span>
                ${record.status !== 'delivered' ? html`<span class="registry-eta">${eta ? 'ETA ' + eta : 'ETA unknown'}</span>` : ''}
            </div>
        </li>`;
    }

    renderImage(image) {
        const gif = this._config.gif_sensor;
        if (!image || image.length < 2 || !gif || gif.length < 2) {
            return html ``;
        }
        
        const gif_sensor = this.hass.states[gif]?.state;
        if (!gif_sensor || gif_sensor === 'unknown' || gif_sensor === 'unavailable') {
            return html ``;
        }
        const lang = this.hass.selectedLanguage || this.hass.language;

        this.numberElements++;
        return html `
      <img class="MailImg clear" src="${gif_sensor}" />
    `;
    }

    renderCamera(camera) {
        const camera_entity = this._config.camera_entity;
        if (!camera || camera.length === 0 || !camera_entity || camera_entity.length === 0) {
            return html ``;
        }

        const cameraObjt = this.hass.states[camera_entity];
        const camera_url = cameraObjt?.attributes?.entity_picture;
        if (!camera_url || cameraObjt.state === 'unknown' || cameraObjt.state === 'unavailable') {
            return html ``;
        }
        const separator = camera_url.includes('?') ? '&' : '?';

        const lang = this.hass.selectedLanguage || this.hass.language;

        this.numberElements++;
        return html `
        <img class="MailImg clear" src="${camera_url}${separator}interval=30" />
    `;
    }

    _handleClick() {
        fireEvent(this, "hass-more-info", {
            entityId: this._config.updated
        });
    }

    getCardSize() {
        return 3;
    }

    renderStyle() {
        return html `
            <style>
                ha-card {
                    cursor: pointer;
                    margin: auto;
                    padding: 1em;
                    position: relative;
                }

                a {
                    color: var(--secondary-text-color)
                }

                .spacer {
                    padding-top: 1em;
                }

                .clear {
                    clear: both;
                }

                .title {
                    position: relative;
                    font-weight: 300;
                    font-size: 2em;
                    color: var(--primary-text-color);
                }

                .details {
                    margin-bottom: .5em;
                }

                .items {
                    list-style: none;
                    padding: 0;
                    margin: 0;
                    display: flex;
                    flex-wrap: wrap;
                }

                .item {
                    flex: 0 1 30%;
                    margin-bottom: .5rem;
                }
                .no-break {
                    white-space: nowrap;
                }
                .space-center {
                    justify-content: center;
                }
                .space-evenly {
                    justify-content: space-evenly;
                }

                .space-between {
                    justify-content: space-between;
                }

                .mail-clear {
                    clear: both;
                }

                .mail-and-packages {
                    margin: auto;
                    padding-top: 2em;
                    padding-bottom: 2em;
                    padding-left: 2em;
                    padding-right: 2em;
                    position: relative;
                }

                .mail-ha-icon {
                    height: 18px;
                    padding-right: 5px;
                    color: var(--paper-item-icon-color);
                }

                .mail-badge {
                    display: inline-flex;
                    width: 24px;
                    height: 24px;
                    align-items: center;
                    justify-content: center;
                    vertical-align: middle;
                    background: #29438d;
                    color: #fff;
                }

                .mail-badge ha-icon {
                    --mdc-icon-size: 18px;
                }

                .carrier-logo {
                    width: 24px;
                    height: 24px;
                    object-fit: contain;
                    vertical-align: middle;
                }

                .MailImg {
                    position: relative;
                    width: 100%;
                    height: auto;
                    margin-top: 1em;
                }

                .summary-grid {
                    display: grid;
                    grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
                    gap: .45rem;
                    margin-top: .65rem;
                }
                .summary-grid > div {
                    border: 1px solid var(--divider-color, #7775);
                    border-radius: .5rem;
                    display: flex;
                    flex-direction: column;
                    gap: .15rem;
                    padding: .5rem;
                }
                .summary-grid span { font-size: .8rem; color: var(--secondary-text-color); }
                .summary-grid strong { font-size: 1.2rem; }
                .registry-tiles {
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: .45rem;
                }
                .registry-tile {
                    display: flex;
                    align-items: center;
                    border: 1px solid var(--divider-color, #7775);
                    border-radius: .55rem;
                    max-width: 100%;
                    overflow: hidden;
                }
                .registry-filter, .registry-clear {
                    font: inherit;
                    color: var(--primary-text-color);
                    background: transparent;
                    cursor: pointer;
                    border: none;
                }
                .registry-filter {
                    display: flex;
                    align-items: center;
                    gap: .45rem;
                    padding: .4rem;
                    text-align: left;
                    min-height: 44px;
                }
                .registry-filter[aria-pressed="true"] {
                    background: var(--secondary-background-color, #7773);
                    box-shadow: inset 0 -3px var(--primary-color, #039be5);
                }
                .registry-filter span { display: flex; flex-direction: column; }
                .registry-filter small { color: var(--secondary-text-color); white-space: nowrap; }
                .registry-site { padding: .5rem; text-decoration: none; font-size: 1.1rem; }
                .registry-mail { display:flex; align-items:center; gap:.35rem; }
                .registry-clear { border: 1px solid var(--divider-color, #7775); border-radius: .4rem; padding: .35rem; }
                .registry-order-link { display: inline-block; margin-left: .45rem; }
                .package-registry {
                    cursor: default;
                    border-top: 1px solid var(--divider-color, #7775);
                    padding-top: .8rem;
                    margin: .8rem 0;
                    color: var(--primary-text-color);
                }
                .registry-heading {
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    justify-content: space-between;
                    gap: .5rem;
                }
                .registry-heading h2 { font-size: 1.1rem; margin: 0; font-weight: 600; }
                .registry-heading small, .registry-note { color: var(--secondary-text-color); }
                .registry-count { font-size: .8rem; color: var(--secondary-text-color); }
                .registry-section h3 {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    margin: .9rem 0 .3rem;
                    font-size: .85rem;
                    font-weight: 600;
                    color: var(--secondary-text-color);
                }
                .registry-list { margin: 0; padding: 0; list-style: none; }
                .registry-item {
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    gap: .5rem;
                    border-top: 1px solid var(--divider-color, #7773);
                    padding: .65rem .25rem;
                }
                .registry-item:first-child { border-top: 0; }
                .registry-carrier {
                    display: flex;
                    align-items: center;
                    flex: 0 0 24px;
                    color: var(--secondary-text-color);
                }
                .registry-description {
                    flex: 1 1 8rem;
                    min-width: 0;
                    overflow-wrap: anywhere;
                }
                .registry-primary, .registry-description-text { font-size: .9rem; }
                .registry-identifier {
                    color: var(--secondary-text-color);
                    font-size: .76rem;
                    overflow-wrap: anywhere;
                }
                .registry-identifier a { text-decoration: underline; }
                .registry-meta {
                    flex: 0 1 auto;
                    display: flex;
                    flex-direction: column;
                    text-align: right;
                    gap: .15rem;
                    font-size: .8rem;
                    max-width: 100%;
                    overflow-wrap: anywhere;
                }
                .registry-status { font-weight: 600; }
                .registry-exception .registry-status { color: var(--error-color, #d32f2f); }
                .registry-eta { color: var(--secondary-text-color); }
                .usps_update {
                    font-size: .7em;
                }
        </style>
    `;
    }

}
if (!customElements.get("mail-and-packages-card")) {
    customElements.define("mail-and-packages-card", MailAndPackagesCard);
}
if (typeof window !== "undefined") {
    window.customCards = window.customCards || [];
    if (!window.customCards.some(card => card.type === "mail-and-packages-card")) {
        window.customCards.push({
            type: "mail-and-packages-card",
            name: "Mail and Packages",
            description: "Mail summary, delivery counts, and optional email-derived package tracking.",
            preview: true,
            documentationURL: "https://github.com/lyonsad/Home-Assistant-Mail-And-Packages-Custom-Card"
        });
    }
}
