// The registry is optional. Existing summary sensors still supply the summary card.
const CARRIERS = {
    ups: 'UPS', fedex: 'FedEx', usps: 'USPS', amazon: 'Amazon',
    dhl: 'DHL', ontrac: 'OnTrac'
};
const STATUS = {
    detected: 'Detected', in_transit: 'In transit', out_for_delivery: 'Out for delivery',
    ready_for_pickup: 'Ready for pickup', delivered: 'Delivered'
};
const STATUS_RANK = Object.keys(STATUS);
const TRACKING_HOSTS = {
    ups: ['ups.com', 'www.ups.com'],
    fedex: ['fedex.com', 'www.fedex.com'],
    usps: ['usps.com', 'www.usps.com', 'tools.usps.com'],
    amazon: ['amazon.com', 'www.amazon.com'],
    dhl: ['dhl.com', 'www.dhl.com', 'mydhl.express.dhl'],
    ontrac: ['ontrac.com', 'www.ontrac.com']
};

export function registryEntities(hass, config, knownIds = []) {
    if (config.package_details === false) return [];
    const states = hass?.states || {};
    // An explicitly selected registry that disappears should be reported
    // unavailable, not quietly replaced by unrelated legacy counts.
    if (typeof config.package_registry === 'string' && config.package_registry.startsWith('sensor.')) {
        return [config.package_registry];
    }
    return Object.keys(states).sort().filter(id => {
        const entity = states[id];
        const unavailable = ['unknown', 'unavailable'].includes(entity?.state);
        return id.startsWith('sensor.') && (
            entity?.attributes?.source === 'email_notifications' ||
            (unavailable && (knownIds.includes(id) || id.endsWith('_package_registry')))
        );
    });
}

// Never use an order number as a tracking number. Open only a fixed
// first-party URL with Amazon's documented 17-digit order number format.
export function amazonOrderUrl(record) {
    if (record?.carrier !== 'amazon' || record.kind !== 'order' ||
        typeof record.identifier !== 'string' || record.identifier.length !== 19 ||
        !/^\d{3}-\d{7}-\d{7}$/.test(record.identifier)) return null;
    return 'https://www.amazon.com/gp/your-account/order-details?orderID=' +
        encodeURIComponent(record.identifier);
}

// A merchant filter is only available for independently recognized sender
// domains. Never infer a retailer from a description, carrier, or legacy total.
export function retailerKey(record) {
    const domain = typeof record?.merchant === 'string' ? record.merchant.trim().toLowerCase() : '';
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain)) return null;
    if (domain === 'walmart.com' || domain.endsWith('.walmart.com')) return 'walmart';
    if (domain === 'homedepot.com' || domain.endsWith('.homedepot.com')) return 'home_depot';
    return null;
}

export function registrySummary(groups) {
    const records = Object.values(groups).flat();
    const counts = {activeParcels: 0, deliveredParcels: 0, activeOrders: 0, orderDeliveries: 0};
    for (const record of records) {
        if (record.kind === 'order') {
            counts[record.status === 'delivered' ? 'orderDeliveries' : 'activeOrders']++;
        } else {
            counts[record.status === 'delivered' ? 'deliveredParcels' : 'activeParcels']++;
        }
    }
    return counts;
}

export function filterRecords(records, key) {
    if (!key) return records;
    if (key === 'walmart' || key === 'home_depot') return records.filter(record => retailerKey(record) === key);
    return records.filter(record => record.carrier === key);
}

export function safeTrackingUrl(record) {
    if (typeof record.tracking_url !== 'string') return null;
    try {
        const url = new URL(record.tracking_url);
        if (url.protocol !== 'https:' || url.username || url.password ||
            url.port || !TRACKING_HOSTS[record.carrier]?.includes(url.hostname)) return null;
        return url.href;
    } catch {
        return null;
    }
}

function string(value, limit = 200) {
    return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}
function etaDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}
function dateNumber(value) {
    const time = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(time) ? time : 0;
}
function normalize(record) {
    if (!record || typeof record !== 'object' ||
        !Object.hasOwn(CARRIERS, record.carrier) ||
        !['tracking', 'order'].includes(record.kind) ||
        (record.kind === 'order' && record.carrier !== 'amazon') ||
        !Object.hasOwn(STATUS, record.status)) return null;
    const identifier = string(record.identifier);
    if (!identifier || record.id !== `${record.carrier}:${record.kind}:${identifier}`) return null;
    return {
        id: record.id,
        carrier: record.carrier,
        carrierLabel: CARRIERS[record.carrier],
        kind: record.kind,
        identifier,
        tracking_number: record.kind === 'tracking' ? string(record.tracking_number) || identifier : null,
        status: record.status,
        statusDate: string(record.status_date, 40),
        statusLabel: record.kind === 'order' && record.status === 'delivered' ? 'Delivery reported' : STATUS[record.status],
        exception: record.exception === true && record.status !== 'delivered',
        eta: etaDate(record.eta),
        merchant: string(record.merchant),
        description: string(record.description),
        tracking_url: safeTrackingUrl(record),
        time: dateNumber(record.status_date) || dateNumber(record.last_seen) || dateNumber(record.first_seen),
        lastSeen: dateNumber(record.last_seen)
    };
}

function winner(a, b) {
    // Delivery is terminal for a tracking identifier. A single Amazon order may
    // contain multiple shipments, so order-level delivery is not terminal.
    if (a.kind === 'tracking' && (a.status === 'delivered') !== (b.status === 'delivered')) {
        return a.status === 'delivered' ? a : b;
    }
    if (a.time !== b.time) return a.time > b.time ? a : b;
    const rank = STATUS_RANK.indexOf(a.status) - STATUS_RANK.indexOf(b.status);
    if (rank !== 0) return rank > 0 ? a : b;
    if (a.exception !== b.exception) return a.exception ? a : b;
    if (a.lastSeen !== b.lastSeen) return a.lastSeen > b.lastSeen ? a : b;
    return a;
}

function mergeRecords(a, b) {
    const preferred = winner(a, b);
    const other = preferred === a ? b : a;
    // Fill descriptive metadata, but never revive old status, exception, or an
    // outdated ETA from a superseded notification. Equal-time matching records
    // may complement each other with an ETA.
    return {
        ...preferred,
        merchant: preferred.merchant || other.merchant,
        description: preferred.description || other.description,
        tracking_url: preferred.tracking_url || other.tracking_url,
        eta: preferred.eta || (preferred.time === other.time && preferred.status === other.status
            ? other.eta : null)
    };
}

export function localToday(now, timeZone) {
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
        }).formatToParts(now);
        const part = type => parts.find(p => p.type === type).value;
        return `${part('year')}-${part('month')}-${part('day')}`;
    } catch {
        return localToday(now, undefined);
    }
}

export function packageGroups(hass, config, now = new Date(), knownIds = []) {
    const ids = registryEntities(hass, config, knownIds);
    if (!ids.length) return null;
    const records = new Map();
    let available = 0;
    for (const id of ids) {
        const entity = hass.states[id];
        if (!entity || ['unknown', 'unavailable'].includes(entity.state) ||
            entity.attributes?.source !== 'email_notifications' ||
            !Array.isArray(entity.attributes.packages)) continue;
        available++;
        const attrs = entity.attributes;
        for (const field of ['packages', 'active_orders', 'recently_delivered']) {
            if (!Array.isArray(attrs[field])) continue;
            for (const raw of attrs[field]) {
                const record = normalize(raw);
                if (record) records.set(record.id, records.has(record.id) ? mergeRecords(records.get(record.id), record) : record);
            }
        }
    }
    const today = localToday(now, hass.config?.time_zone);
    const groups = {
        attention: [], today: [], transit: [], orders: [], delivered: []
    };
    for (const record of records.values()) {
        if (record.status === 'delivered') {
            // Deduplicate before hiding older deliveries, so yesterday's
            // delivered parcel cannot reappear as a stale active notice.
            const deliveredDay = etaDate(record.statusDate) ||
                (record.statusDate.includes('T') && dateNumber(record.statusDate)
                    ? localToday(new Date(record.statusDate), hass.config?.time_zone) : null);
            if (deliveredDay === today) groups.delivered.push(record);
        } else if (record.kind === 'order') groups.orders.push(record);
        else if (record.exception || ['out_for_delivery', 'ready_for_pickup'].includes(record.status)) groups.attention.push(record);
        else if (record.eta === today) groups.today.push(record);
        else groups.transit.push(record);
    }
    const byEta = (a, b) => (a.eta || '9999').localeCompare(b.eta || '9999') || b.time - a.time || a.id.localeCompare(b.id);
    groups.attention.sort((a, b) => Number(b.exception) - Number(a.exception) || byEta(a, b));
    groups.today.sort(byEta);
    groups.transit.sort(byEta);
    groups.orders.sort(byEta);
    groups.delivered.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
    return {groups, available, total: ids.length, today};
}
