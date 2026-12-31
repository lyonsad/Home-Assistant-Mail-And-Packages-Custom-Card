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

function registryEntities(hass, config, knownIds = []) {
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
function amazonOrderUrl(record) {
    if (record?.carrier !== 'amazon' || record.kind !== 'order' ||
        typeof record.identifier !== 'string' || record.identifier.length !== 19 ||
        !/^\d{3}-\d{7}-\d{7}$/.test(record.identifier)) return null;
    return 'https://www.amazon.com/gp/your-account/order-details?orderID=' +
        encodeURIComponent(record.identifier);
}

// A merchant filter is only available for independently recognized sender
// domains. Never infer a retailer from a description, carrier, or legacy total.
function retailerKey(record) {
    const domain = typeof record?.merchant === 'string' ? record.merchant.trim().toLowerCase() : '';
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain)) return null;
    if (domain === 'walmart.com' || domain.endsWith('.walmart.com')) return 'walmart';
    if (domain === 'homedepot.com' || domain.endsWith('.homedepot.com')) return 'home_depot';
    return null;
}

function registrySummary(groups) {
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

function filterRecords(records, key) {
    if (!key) return records;
    if (key === 'walmart' || key === 'home_depot') return records.filter(record => retailerKey(record) === key);
    return records.filter(record => record.carrier === key);
}

function safeTrackingUrl(record) {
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

function localToday(now, timeZone) {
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

function packageGroups(hass, config, now = new Date(), knownIds = []) {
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

// Bundled logos avoid external requests and additional HACS asset paths.
// USPS, UPS, FedEx, Amazon: existing custom-card src/img assets.
// Walmart: https://brandcenter.walmart.com/brand/brand-identity/spark
// Home Depot: https://corporate.homedepot.com/media/home-depot-logojpg
const CARRIER_LOGOS = {
    "usps": "data:image/png;base64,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UmVhZHlxyWU8AAADg2lUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPD94cGFja2V0IGJlZ2luPSLvu78iIGlkPSJXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQiPz4gPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyIgeDp4bXB0az0iQWRvYmUgWE1QIENvcmUgNi4wLWMwMDYgNzkuMTY0NzUzLCAyMDIxLzAyLzE1LTExOjUyOjEzICAgICAgICAiPiA8cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPiA8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIiB4bWxuczp4bXBNTT0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wL21tLyIgeG1sbnM6c3RSZWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9zVHlwZS9SZXNvdXJjZVJlZiMiIHhtbG5zOnhtcD0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wLyIgeG1wTU06T3JpZ2luYWxEb2N1bWVudElEPSJ4bXAuZGlkOmIwYzViYWEyLTdlZWItNDRkNy1hMWQxLTYzMjMxMWNlZWU0YSIgeG1wTU06RG9jdW1lbnRJRD0ieG1wLmRpZDpDNkQyRDZBRjg3N0ExMUVCOTY0MUVCMzhGRDRDQUI4QiIgeG1wTU06SW5zdGFuY2VJRD0ieG1wLmlpZDpDNkQyRDZBRTg3N0ExMUVCOTY0MUVCMzhGRDRDQUI4QiIgeG1wOkNyZWF0b3JUb29sPSJBZG9iZSBQaG90b3Nob3AgMjIuMyAoTWFjaW50b3NoKSI+IDx4bXBNTTpEZXJpdmVkRnJvbSBzdFJlZjppbnN0YW5jZUlEPSJ4bXAuaWlkOjZkMTA2MWVkLTYyYjYtNGE2Mi05NmM1LTI5ZDMwZmUwNjMzMyIgc3RSZWY6ZG9jdW1lbnRJRD0iYWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjFhNWQ1MjQ4LTUyMWYtZjY0Zi1iOTdhLTczMTg3NDBiZGViYiIvPiA8L3JkZjpEZXNjcmlwdGlvbj4gPC9yZGY6UkRGPiA8L3g6eG1wbWV0YT4gPD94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",
    "ups": "data:image/png;base64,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UmVhZHlxyWU8AAADg2lUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPD94cGFja2V0IGJlZ2luPSLvu78iIGlkPSJXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQiPz4gPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyIgeDp4bXB0az0iQWRvYmUgWE1QIENvcmUgNi4wLWMwMDYgNzkuMTY0NzUzLCAyMDIxLzAyLzE1LTExOjUyOjEzICAgICAgICAiPiA8cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPiA8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIiB4bWxuczp4bXBNTT0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wL21tLyIgeG1sbnM6c3RSZWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9zVHlwZS9SZXNvdXJjZVJlZiMiIHhtbG5zOnhtcD0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wLyIgeG1wTU06T3JpZ2luYWxEb2N1bWVudElEPSJ4bXAuZGlkOmIwYzViYWEyLTdlZWItNDRkNy1hMWQxLTYzMjMxMWNlZWU0YSIgeG1wTU06RG9jdW1lbnRJRD0ieG1wLmRpZDpDNkQyRDZCMzg3N0ExMUVCOTY0MUVCMzhGRDRDQUI4QiIgeG1wTU06SW5zdGFuY2VJRD0ieG1wLmlpZDpDNkQyRDZCMjg3N0ExMUVCOTY0MUVCMzhGRDRDQUI4QiIgeG1wOkNyZWF0b3JUb29sPSJBZG9iZSBQaG90b3Nob3AgMjIuMyAoTWFjaW50b3NoKSI+IDx4bXBNTTpEZXJpdmVkRnJvbSBzdFJlZjppbnN0YW5jZUlEPSJ4bXAuaWlkOjZkMTA2MWVkLTYyYjYtNGE2Mi05NmM1LTI5ZDMwZmUwNjMzMyIgc3RSZWY6ZG9jdW1lbnRJRD0iYWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjFhNWQ1MjQ4LTUyMWYtZjY0Zi1iOTdhLTczMTg3NDBiZGViYiIvPiA8L3JkZjpEZXNjcmlwdGlvbj4gPC9yZGY6UkRGPiA8L3g6eG1wbWV0YT4gPD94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",
    "fedex": "data:image/png;base64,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UmVhZHlxyWU8AAADg2lUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPD94cGFja2V0IGJlZ2luPSLvu78iIGlkPSJXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQiPz4gPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyIgeDp4bXB0az0iQWRvYmUgWE1QIENvcmUgNi4wLWMwMDYgNzkuMTY0NzUzLCAyMDIxLzAyLzE1LTExOjUyOjEzICAgICAgICAiPiA8cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPiA8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIiB4bWxuczp4bXBNTT0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wL21tLyIgeG1sbnM6c3RSZWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9zVHlwZS9SZXNvdXJjZVJlZiMiIHhtbG5zOnhtcD0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wLyIgeG1wTU06T3JpZ2luYWxEb2N1bWVudElEPSJ4bXAuZGlkOmIwYzViYWEyLTdlZWItNDRkNy1hMWQxLTYzMjMxMWNlZWU0YSIgeG1wTU06RG9jdW1lbnRJRD0ieG1wLmRpZDpDNzQ3NjE4RTg3N0ExMUVCOTY0MUVCMzhGRDRDQUI4QiIgeG1wTU06SW5zdGFuY2VJRD0ieG1wLmlpZDpDNzQ3NjE4RDg3N0ExMUVCOTY0MUVCMzhGRDRDQUI4QiIgeG1wOkNyZWF0b3JUb29sPSJBZG9iZSBQaG90b3Nob3AgMjIuMyAoTWFjaW50b3NoKSI+IDx4bXBNTTpEZXJpdmVkRnJvbSBzdFJlZjppbnN0YW5jZUlEPSJ4bXAuaWlkOjZkMTA2MWVkLTYyYjYtNGE2Mi05NmM1LTI5ZDMwZmUwNjMzMyIgc3RSZWY6ZG9jdW1lbnRJRD0iYWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjFhNWQ1MjQ4LTUyMWYtZjY0Zi1iOTdhLTczMTg3NDBiZGViYiIvPiA8L3JkZjpEZXNjcmlwdGlvbj4gPC9yZGY6UkRGPiA8L3g6eG1wbWV0YT4gPD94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",
    "amazon": "data:image/png;base64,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UmVhZHlxyWU8AAADg2lUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPD94cGFja2V0IGJlZ2luPSLvu78iIGlkPSJXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQiPz4gPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyIgeDp4bXB0az0iQWRvYmUgWE1QIENvcmUgNi4wLWMwMDYgNzkuMTY0NzUzLCAyMDIxLzAyLzE1LTExOjUyOjEzICAgICAgICAiPiA8cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPiA8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIiB4bWxuczp4bXBNTT0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wL21tLyIgeG1sbnM6c3RSZWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9zVHlwZS9SZXNvdXJjZVJlZiMiIHhtbG5zOnhtcD0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wLyIgeG1wTU06T3JpZ2luYWxEb2N1bWVudElEPSJ4bXAuZGlkOmIwYzViYWEyLTdlZWItNDRkNy1hMWQxLTYzMjMxMWNlZWU0YSIgeG1wTU06RG9jdW1lbnRJRD0ieG1wLmRpZDpDNkQyRDZBQjg3N0ExMUVCOTY0MUVCMzhGRDRDQUI4QiIgeG1wTU06SW5zdGFuY2VJRD0ieG1wLmlpZDpDNkQyRDZBQTg3N0ExMUVCOTY0MUVCMzhGRDRDQUI4QiIgeG1wOkNyZWF0b3JUb29sPSJBZG9iZSBQaG90b3Nob3AgMjIuMyAoTWFjaW50b3NoKSI+IDx4bXBNTTpEZXJpdmVkRnJvbSBzdFJlZjppbnN0YW5jZUlEPSJ4bXAuaWlkOjZkMTA2MWVkLTYyYjYtNGE2Mi05NmM1LTI5ZDMwZmUwNjMzMyIgc3RSZWY6ZG9jdW1lbnRJRD0iYWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjFhNWQ1MjQ4LTUyMWYtZjY0Zi1iOTdhLTczMTg3NDBiZGViYiIvPiA8L3JkZjpEZXNjcmlwdGlvbj4gPC9yZGY6UkRGPiA8L3g6eG1wbWV0YT4gPD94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",
    "walmart": "data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzcxIiBoZWlnaHQ9IjQxOCIgdmlld0JveD0iMCAwIDM3MSA0MTgiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+Cgo8ZyBjbGlwLXBhdGg9InVybCgjY2xpcDBfNzc2XzE0NTgpIj4KPHBhdGggZD0iTTI2MS4xNjQgMTkwLjA0MkMyNjkuODYxIDE4OC4yNTYgMzQ2Ljc3OSAxNTMuMDA5IDM1My42NCAxNDkuMDQ2QzM2OS4zMTcgMTM5Ljk5NCAzNzQuNjg0IDExOS45NTEgMzY1LjYzMyAxMDQuMjgxQzM1Ni41ODEgODguNjExMiAzMzYuNTM4IDgzLjIzNzMgMzIwLjg2OCA5Mi4yODg5QzMxNCA5Ni4yNTE2IDI0NS4wMjEgMTQ1LjI0MyAyMzkuMTI1IDE1MS44NzVDMjMyLjM2OCAxNTkuNDgxIDIzMS4yIDE3MC4zNTQgMjM2LjE5OSAxNzkuMDA5QzI0MS4xOTcgMTg3LjY2NSAyNTEuMjAxIDE5Mi4wOTMgMjYxLjE2NCAxOTAuMDQyWiIgZmlsbD0iI0ZGQzIyMCIvPgo8cGF0aCBkPSJNMzUzLjY0IDI2OC4wOEMzNDYuNzcyIDI2NC4xMTcgMjY5Ljg1NCAyMjguODcgMjYxLjE2NCAyMjcuMDgzQzI1MS4yMDEgMjI1LjAzMiAyNDEuMTk3IDIyOS40NTQgMjM2LjE5OSAyMzguMTE2QzIzMS4yIDI0Ni43NzEgMjMyLjM2OCAyNTcuNjUxIDIzOS4xMjUgMjY1LjI1QzI0NS4wMjEgMjcxLjg4MiAzMTQuMDA3IDMyMC44NzQgMzIwLjg2OCAzMjQuODM3QzMzNi41NDUgMzMzLjg4OCAzNTYuNTg4IDMyOC41MTQgMzY1LjYzMyAzMTIuODQ0QzM3NC42ODQgMjk3LjE2NyAzNjkuMzExIDI3Ny4xMjQgMzUzLjY0IDI2OC4wOFoiIGZpbGw9IiNGRkMyMjAiLz4KPHBhdGggZD0iTTE4NS4wMTcgMjY3LjY2M0MxNzUuMDIgMjY3LjY2MyAxNjYuMTg0IDI3NC4xMTUgMTYyLjk3OSAyODMuNzY0QzE2MC4xODQgMjkyLjE5IDE1Mi4yNDUgMzc2LjQyMiAxNTIuMjQ1IDM4NC4zNDdDMTUyLjI0NSA0MDIuNDQ0IDE2Ni45MTQgNDE3LjExOSAxODUuMDE3IDQxNy4xMTlDMjAzLjEyMSA0MTcuMTE5IDIxNy43OSA0MDIuNDUxIDIxNy43OSAzODQuMzQ3QzIxNy43OSAzNzYuNDIyIDIwOS44NSAyOTIuMTgzIDIwNy4wNTYgMjgzLjc2NEMyMDMuODUxIDI3NC4xMDggMTk1LjAxNCAyNjcuNjYzIDE4NS4wMTcgMjY3LjY2M1oiIGZpbGw9IiNGRkMyMjAiLz4KPHBhdGggZD0iTTEwOC44NzIgMjI3LjA4NEMxMDAuMTgyIDIyOC44NzEgMjMuMjU3MiAyNjQuMTE4IDE2LjM5NTUgMjY4LjA4QzAuNzE4NDg1IDI3Ny4xMzIgLTQuNjQ4NTQgMjk3LjE3NSA0LjQwMzEgMzEyLjg0NUMxMy40NTQ3IDMyOC41MjIgMzMuNDk3NyAzMzMuODg5IDQ5LjE2NzcgMzI0LjgzN0M1Ni4wMzY0IDMyMC44NzUgMTI1LjAxNSAyNzEuODgzIDEzMC45MTEgMjY1LjI1MUMxMzcuNjY4IDI1Ny42NDUgMTM4LjgzNiAyNDYuNzcyIDEzMy44MzcgMjM4LjExN0MxMjguODM5IDIyOS40NjEgMTE4LjgzNSAyMjUuMDMzIDEwOC44NzIgMjI3LjA4NFoiIGZpbGw9IiNGRkMyMjAiLz4KPHBhdGggZD0iTTQ5LjE2NjIgOTIuMjg4OUMzMy40ODkyIDgzLjIzNzMgMTMuNDQ2MyA4OC42MTEyIDQuNDAxNTggMTA0LjI4MUMtNC42NTAwNiAxMTkuOTU4IDAuNzIzOTE5IDE0MC4wMDEgMTYuMzk0IDE0OS4wNDZDMjMuMjYyNiAxNTMuMDA5IDEwMC4xODEgMTg4LjI1NiAxMDguODcxIDE5MC4wNDJDMTE4LjgzMyAxOTIuMDkzIDEyOC44MzcgMTg3LjY3MiAxMzMuODM2IDE3OS4wMDlDMTM4LjgzNCAxNzAuMzU0IDEzNy42NjcgMTU5LjQ3NCAxMzAuOTA5IDE1MS44NzVDMTI1LjAxNCAxNDUuMjQzIDU2LjAzNDkgOTYuMjUxNiA0OS4xNjYyIDkyLjI4ODlaIiBmaWxsPSIjRkZDMjIwIi8+CjxwYXRoIGQ9Ik0xODUuMDE3IDBDMTY2LjkyMSAwIDE1Mi4yNDUgMTQuNjY4OSAxNTIuMjQ1IDMyLjc3MjJDMTUyLjI0NSA0MC42OTc2IDE2MC4xODQgMTI0LjkzNiAxNjIuOTc5IDEzMy4zNjJDMTY2LjE4NCAxNDMuMDE5IDE3NS4wMiAxNDkuNDYzIDE4NS4wMTcgMTQ5LjQ2M0MxOTUuMDE0IDE0OS40NjMgMjAzLjg1MSAxNDMuMDEyIDIwNy4wNTYgMTMzLjM2MkMyMDkuODUgMTI0LjkzNiAyMTcuNzkgNDAuNzA0NiAyMTcuNzkgMzIuNzcyMkMyMTcuNzkgMTQuNjc1OSAyMDMuMTIxIDAgMTg1LjAxNyAwWiIgZmlsbD0iI0ZGQzIyMCIvPgo8L2c+CjxkZWZzPgo8Y2xpcFBhdGggaWQ9ImNsaXAwXzc3Nl8xNDU4Ij4KPHJlY3Qgd2lkdGg9IjM3MC4wMzMiIGhlaWdodD0iNDE4IiBmaWxsPSJ3aGl0ZSIvPgo8L2NsaXBQYXRoPgo8L2RlZnM+Cjwvc3ZnPgo=",
    "home_depot": "data:image/png;base64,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"
};

/**
 * @license
 * Copyright 2019 Google LLC
 * SPDX-License-Identifier: BSD-3-Clause
 */
const t$1=globalThis,e$2=t$1.ShadowRoot&&(void 0===t$1.ShadyCSS||t$1.ShadyCSS.nativeShadow)&&"adoptedStyleSheets"in Document.prototype&&"replace"in CSSStyleSheet.prototype,s$2=Symbol(),o$3=new WeakMap;let n$2 = class n{constructor(t,e,o){if(this._$cssResult$=true,o!==s$2)throw Error("CSSResult is not constructable. Use `unsafeCSS` or `css` instead.");this.cssText=t,this.t=e;}get styleSheet(){let t=this.o;const s=this.t;if(e$2&&void 0===t){const e=void 0!==s&&1===s.length;e&&(t=o$3.get(s)),void 0===t&&((this.o=t=new CSSStyleSheet).replaceSync(this.cssText),e&&o$3.set(s,t));}return t}toString(){return this.cssText}};const r$2=t=>new n$2("string"==typeof t?t:t+"",void 0,s$2),i$3=(t,...e)=>{const o=1===t.length?t[0]:e.reduce((e,s,o)=>e+(t=>{if(true===t._$cssResult$)return t.cssText;if("number"==typeof t)return t;throw Error("Value passed to 'css' function must be a 'css' function result: "+t+". Use 'unsafeCSS' to pass non-literal values, but take care to ensure page security.")})(s)+t[o+1],t[0]);return new n$2(o,t,s$2)},S$1=(s,o)=>{if(e$2)s.adoptedStyleSheets=o.map(t=>t instanceof CSSStyleSheet?t:t.styleSheet);else for(const e of o){const o=document.createElement("style"),n=t$1.litNonce;void 0!==n&&o.setAttribute("nonce",n),o.textContent=e.cssText,s.appendChild(o);}},c$2=e$2?t=>t:t=>t instanceof CSSStyleSheet?(t=>{let e="";for(const s of t.cssRules)e+=s.cssText;return r$2(e)})(t):t;

/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: BSD-3-Clause
 */const{is:i$2,defineProperty:e$1,getOwnPropertyDescriptor:h$1,getOwnPropertyNames:r$1,getOwnPropertySymbols:o$2,getPrototypeOf:n$1}=Object,a$1=globalThis,c$1=a$1.trustedTypes,l$1=c$1?c$1.emptyScript:"",p$1=a$1.reactiveElementPolyfillSupport,d$1=(t,s)=>t,u$1={toAttribute(t,s){switch(s){case Boolean:t=t?l$1:null;break;case Object:case Array:t=null==t?t:JSON.stringify(t);}return t},fromAttribute(t,s){let i=t;switch(s){case Boolean:i=null!==t;break;case Number:i=null===t?null:Number(t);break;case Object:case Array:try{i=JSON.parse(t);}catch(t){i=null;}}return i}},f$1=(t,s)=>!i$2(t,s),b$1={attribute:true,type:String,converter:u$1,reflect:false,useDefault:false,hasChanged:f$1};Symbol.metadata??=Symbol("metadata"),a$1.litPropertyMetadata??=new WeakMap;let y$1 = class y extends HTMLElement{static addInitializer(t){this._$Ei(),(this.l??=[]).push(t);}static get observedAttributes(){return this.finalize(),this._$Eh&&[...this._$Eh.keys()]}static createProperty(t,s=b$1){if(s.state&&(s.attribute=false),this._$Ei(),this.prototype.hasOwnProperty(t)&&((s=Object.create(s)).wrapped=true),this.elementProperties.set(t,s),!s.noAccessor){const i=Symbol(),h=this.getPropertyDescriptor(t,i,s);void 0!==h&&e$1(this.prototype,t,h);}}static getPropertyDescriptor(t,s,i){const{get:e,set:r}=h$1(this.prototype,t)??{get(){return this[s]},set(t){this[s]=t;}};return {get:e,set(s){const h=e?.call(this);r?.call(this,s),this.requestUpdate(t,h,i);},configurable:true,enumerable:true}}static getPropertyOptions(t){return this.elementProperties.get(t)??b$1}static _$Ei(){if(this.hasOwnProperty(d$1("elementProperties")))return;const t=n$1(this);t.finalize(),void 0!==t.l&&(this.l=[...t.l]),this.elementProperties=new Map(t.elementProperties);}static finalize(){if(this.hasOwnProperty(d$1("finalized")))return;if(this.finalized=true,this._$Ei(),this.hasOwnProperty(d$1("properties"))){const t=this.properties,s=[...r$1(t),...o$2(t)];for(const i of s)this.createProperty(i,t[i]);}const t=this[Symbol.metadata];if(null!==t){const s=litPropertyMetadata.get(t);if(void 0!==s)for(const[t,i]of s)this.elementProperties.set(t,i);}this._$Eh=new Map;for(const[t,s]of this.elementProperties){const i=this._$Eu(t,s);void 0!==i&&this._$Eh.set(i,t);}this.elementStyles=this.finalizeStyles(this.styles);}static finalizeStyles(s){const i=[];if(Array.isArray(s)){const e=new Set(s.flat(1/0).reverse());for(const s of e)i.unshift(c$2(s));}else void 0!==s&&i.push(c$2(s));return i}static _$Eu(t,s){const i=s.attribute;return  false===i?void 0:"string"==typeof i?i:"string"==typeof t?t.toLowerCase():void 0}constructor(){super(),this._$Ep=void 0,this.isUpdatePending=false,this.hasUpdated=false,this._$Em=null,this._$Ev();}_$Ev(){this._$ES=new Promise(t=>this.enableUpdating=t),this._$AL=new Map,this._$E_(),this.requestUpdate(),this.constructor.l?.forEach(t=>t(this));}addController(t){(this._$EO??=new Set).add(t),void 0!==this.renderRoot&&this.isConnected&&t.hostConnected?.();}removeController(t){this._$EO?.delete(t);}_$E_(){const t=new Map,s=this.constructor.elementProperties;for(const i of s.keys())this.hasOwnProperty(i)&&(t.set(i,this[i]),delete this[i]);t.size>0&&(this._$Ep=t);}createRenderRoot(){const t=this.shadowRoot??this.attachShadow(this.constructor.shadowRootOptions);return S$1(t,this.constructor.elementStyles),t}connectedCallback(){this.renderRoot??=this.createRenderRoot(),this.enableUpdating(true),this._$EO?.forEach(t=>t.hostConnected?.());}enableUpdating(t){}disconnectedCallback(){this._$EO?.forEach(t=>t.hostDisconnected?.());}attributeChangedCallback(t,s,i){this._$AK(t,i);}_$ET(t,s){const i=this.constructor.elementProperties.get(t),e=this.constructor._$Eu(t,i);if(void 0!==e&&true===i.reflect){const h=(void 0!==i.converter?.toAttribute?i.converter:u$1).toAttribute(s,i.type);this._$Em=t,null==h?this.removeAttribute(e):this.setAttribute(e,h),this._$Em=null;}}_$AK(t,s){const i=this.constructor,e=i._$Eh.get(t);if(void 0!==e&&this._$Em!==e){const t=i.getPropertyOptions(e),h="function"==typeof t.converter?{fromAttribute:t.converter}:void 0!==t.converter?.fromAttribute?t.converter:u$1;this._$Em=e;const r=h.fromAttribute(s,t.type);this[e]=r??this._$Ej?.get(e)??r,this._$Em=null;}}requestUpdate(t,s,i,e=false,h){if(void 0!==t){const r=this.constructor;if(false===e&&(h=this[t]),i??=r.getPropertyOptions(t),!((i.hasChanged??f$1)(h,s)||i.useDefault&&i.reflect&&h===this._$Ej?.get(t)&&!this.hasAttribute(r._$Eu(t,i))))return;this.C(t,s,i);} false===this.isUpdatePending&&(this._$ES=this._$EP());}C(t,s,{useDefault:i,reflect:e,wrapped:h},r){i&&!(this._$Ej??=new Map).has(t)&&(this._$Ej.set(t,r??s??this[t]),true!==h||void 0!==r)||(this._$AL.has(t)||(this.hasUpdated||i||(s=void 0),this._$AL.set(t,s)),true===e&&this._$Em!==t&&(this._$Eq??=new Set).add(t));}async _$EP(){this.isUpdatePending=true;try{await this._$ES;}catch(t){Promise.reject(t);}const t=this.scheduleUpdate();return null!=t&&await t,!this.isUpdatePending}scheduleUpdate(){return this.performUpdate()}performUpdate(){if(!this.isUpdatePending)return;if(!this.hasUpdated){if(this.renderRoot??=this.createRenderRoot(),this._$Ep){for(const[t,s]of this._$Ep)this[t]=s;this._$Ep=void 0;}const t=this.constructor.elementProperties;if(t.size>0)for(const[s,i]of t){const{wrapped:t}=i,e=this[s];true!==t||this._$AL.has(s)||void 0===e||this.C(s,void 0,i,e);}}let t=false;const s=this._$AL;try{t=this.shouldUpdate(s),t?(this.willUpdate(s),this._$EO?.forEach(t=>t.hostUpdate?.()),this.update(s)):this._$EM();}catch(s){throw t=false,this._$EM(),s}t&&this._$AE(s);}willUpdate(t){}_$AE(t){this._$EO?.forEach(t=>t.hostUpdated?.()),this.hasUpdated||(this.hasUpdated=true,this.firstUpdated(t)),this.updated(t);}_$EM(){this._$AL=new Map,this.isUpdatePending=false;}get updateComplete(){return this.getUpdateComplete()}getUpdateComplete(){return this._$ES}shouldUpdate(t){return  true}update(t){this._$Eq&&=this._$Eq.forEach(t=>this._$ET(t,this[t])),this._$EM();}updated(t){}firstUpdated(t){}};y$1.elementStyles=[],y$1.shadowRootOptions={mode:"open"},y$1[d$1("elementProperties")]=new Map,y$1[d$1("finalized")]=new Map,p$1?.({ReactiveElement:y$1}),(a$1.reactiveElementVersions??=[]).push("2.1.2");

/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: BSD-3-Clause
 */
const t=globalThis,i$1=t=>t,s$1=t.trustedTypes,e=s$1?s$1.createPolicy("lit-html",{createHTML:t=>t}):void 0,h="$lit$",o$1=`lit$${Math.random().toFixed(9).slice(2)}$`,n="?"+o$1,r=`<${n}>`,l=document,c=()=>l.createComment(""),a=t=>null===t||"object"!=typeof t&&"function"!=typeof t,u=Array.isArray,d=t=>u(t)||"function"==typeof t?.[Symbol.iterator],f="[ \t\n\f\r]",v=/<(?:(!--|\/[^a-zA-Z])|(\/?[a-zA-Z][^>\s]*)|(\/?$))/g,_=/-->/g,m=/>/g,p=RegExp(`>|${f}(?:([^\\s"'>=/]+)(${f}*=${f}*(?:[^ \t\n\f\r"'\`<>=]|("|')|))|$)`,"g"),g=/'/g,$=/"/g,y=/^(?:script|style|textarea|title)$/i,x=t=>(i,...s)=>({_$litType$:t,strings:i,values:s}),b=x(1),E=Symbol.for("lit-noChange"),A=Symbol.for("lit-nothing"),C=new WeakMap,P=l.createTreeWalker(l,129);function V(t,i){if(!u(t)||!t.hasOwnProperty("raw"))throw Error("invalid template strings array");return void 0!==e?e.createHTML(i):i}const N=(t,i)=>{const s=t.length-1,e=[];let n,l=2===i?"<svg>":3===i?"<math>":"",c=v;for(let i=0;i<s;i++){const s=t[i];let a,u,d=-1,f=0;for(;f<s.length&&(c.lastIndex=f,u=c.exec(s),null!==u);)f=c.lastIndex,c===v?"!--"===u[1]?c=_:void 0!==u[1]?c=m:void 0!==u[2]?(y.test(u[2])&&(n=RegExp("</"+u[2],"g")),c=p):void 0!==u[3]&&(c=p):c===p?">"===u[0]?(c=n??v,d=-1):void 0===u[1]?d=-2:(d=c.lastIndex-u[2].length,a=u[1],c=void 0===u[3]?p:'"'===u[3]?$:g):c===$||c===g?c=p:c===_||c===m?c=v:(c=p,n=void 0);const x=c===p&&t[i+1].startsWith("/>")?" ":"";l+=c===v?s+r:d>=0?(e.push(a),s.slice(0,d)+h+s.slice(d)+o$1+x):s+o$1+(-2===d?i:x);}return [V(t,l+(t[s]||"<?>")+(2===i?"</svg>":3===i?"</math>":"")),e]};class S{constructor({strings:t,_$litType$:i},e){let r;this.parts=[];let l=0,a=0;const u=t.length-1,d=this.parts,[f,v]=N(t,i);if(this.el=S.createElement(f,e),P.currentNode=this.el.content,2===i||3===i){const t=this.el.content.firstChild;t.replaceWith(...t.childNodes);}for(;null!==(r=P.nextNode())&&d.length<u;){if(1===r.nodeType){if(r.hasAttributes())for(const t of r.getAttributeNames())if(t.endsWith(h)){const i=v[a++],s=r.getAttribute(t).split(o$1),e=/([.?@])?(.*)/.exec(i);d.push({type:1,index:l,name:e[2],strings:s,ctor:"."===e[1]?I:"?"===e[1]?L:"@"===e[1]?z:H}),r.removeAttribute(t);}else t.startsWith(o$1)&&(d.push({type:6,index:l}),r.removeAttribute(t));if(y.test(r.tagName)){const t=r.textContent.split(o$1),i=t.length-1;if(i>0){r.textContent=s$1?s$1.emptyScript:"";for(let s=0;s<i;s++)r.append(t[s],c()),P.nextNode(),d.push({type:2,index:++l});r.append(t[i],c());}}}else if(8===r.nodeType)if(r.data===n)d.push({type:2,index:l});else {let t=-1;for(;-1!==(t=r.data.indexOf(o$1,t+1));)d.push({type:7,index:l}),t+=o$1.length-1;}l++;}}static createElement(t,i){const s=l.createElement("template");return s.innerHTML=t,s}}function M(t,i,s=t,e){if(i===E)return i;let h=void 0!==e?s._$Co?.[e]:s._$Cl;const o=a(i)?void 0:i._$litDirective$;return h?.constructor!==o&&(h?._$AO?.(false),void 0===o?h=void 0:(h=new o(t),h._$AT(t,s,e)),void 0!==e?(s._$Co??=[])[e]=h:s._$Cl=h),void 0!==h&&(i=M(t,h._$AS(t,i.values),h,e)),i}class R{constructor(t,i){this._$AV=[],this._$AN=void 0,this._$AD=t,this._$AM=i;}get parentNode(){return this._$AM.parentNode}get _$AU(){return this._$AM._$AU}u(t){const{el:{content:i},parts:s}=this._$AD,e=(t?.creationScope??l).importNode(i,true);P.currentNode=e;let h=P.nextNode(),o=0,n=0,r=s[0];for(;void 0!==r;){if(o===r.index){let i;2===r.type?i=new k(h,h.nextSibling,this,t):1===r.type?i=new r.ctor(h,r.name,r.strings,this,t):6===r.type&&(i=new Z(h,this,t)),this._$AV.push(i),r=s[++n];}o!==r?.index&&(h=P.nextNode(),o++);}return P.currentNode=l,e}p(t){let i=0;for(const s of this._$AV) void 0!==s&&(void 0!==s.strings?(s._$AI(t,s,i),i+=s.strings.length-2):s._$AI(t[i])),i++;}}class k{get _$AU(){return this._$AM?._$AU??this._$Cv}constructor(t,i,s,e){this.type=2,this._$AH=A,this._$AN=void 0,this._$AA=t,this._$AB=i,this._$AM=s,this.options=e,this._$Cv=e?.isConnected??true;}get parentNode(){let t=this._$AA.parentNode;const i=this._$AM;return void 0!==i&&11===t?.nodeType&&(t=i.parentNode),t}get startNode(){return this._$AA}get endNode(){return this._$AB}_$AI(t,i=this){t=M(this,t,i),a(t)?t===A||null==t||""===t?(this._$AH!==A&&this._$AR(),this._$AH=A):t!==this._$AH&&t!==E&&this._(t):void 0!==t._$litType$?this.$(t):void 0!==t.nodeType?this.T(t):d(t)?this.k(t):this._(t);}O(t){return this._$AA.parentNode.insertBefore(t,this._$AB)}T(t){this._$AH!==t&&(this._$AR(),this._$AH=this.O(t));}_(t){this._$AH!==A&&a(this._$AH)?this._$AA.nextSibling.data=t:this.T(l.createTextNode(t)),this._$AH=t;}$(t){const{values:i,_$litType$:s}=t,e="number"==typeof s?this._$AC(t):(void 0===s.el&&(s.el=S.createElement(V(s.h,s.h[0]),this.options)),s);if(this._$AH?._$AD===e)this._$AH.p(i);else {const t=new R(e,this),s=t.u(this.options);t.p(i),this.T(s),this._$AH=t;}}_$AC(t){let i=C.get(t.strings);return void 0===i&&C.set(t.strings,i=new S(t)),i}k(t){u(this._$AH)||(this._$AH=[],this._$AR());const i=this._$AH;let s,e=0;for(const h of t)e===i.length?i.push(s=new k(this.O(c()),this.O(c()),this,this.options)):s=i[e],s._$AI(h),e++;e<i.length&&(this._$AR(s&&s._$AB.nextSibling,e),i.length=e);}_$AR(t=this._$AA.nextSibling,s){for(this._$AP?.(false,true,s);t!==this._$AB;){const s=i$1(t).nextSibling;i$1(t).remove(),t=s;}}setConnected(t){ void 0===this._$AM&&(this._$Cv=t,this._$AP?.(t));}}class H{get tagName(){return this.element.tagName}get _$AU(){return this._$AM._$AU}constructor(t,i,s,e,h){this.type=1,this._$AH=A,this._$AN=void 0,this.element=t,this.name=i,this._$AM=e,this.options=h,s.length>2||""!==s[0]||""!==s[1]?(this._$AH=Array(s.length-1).fill(new String),this.strings=s):this._$AH=A;}_$AI(t,i=this,s,e){const h=this.strings;let o=false;if(void 0===h)t=M(this,t,i,0),o=!a(t)||t!==this._$AH&&t!==E,o&&(this._$AH=t);else {const e=t;let n,r;for(t=h[0],n=0;n<h.length-1;n++)r=M(this,e[s+n],i,n),r===E&&(r=this._$AH[n]),o||=!a(r)||r!==this._$AH[n],r===A?t=A:t!==A&&(t+=(r??"")+h[n+1]),this._$AH[n]=r;}o&&!e&&this.j(t);}j(t){t===A?this.element.removeAttribute(this.name):this.element.setAttribute(this.name,t??"");}}class I extends H{constructor(){super(...arguments),this.type=3;}j(t){this.element[this.name]=t===A?void 0:t;}}class L extends H{constructor(){super(...arguments),this.type=4;}j(t){this.element.toggleAttribute(this.name,!!t&&t!==A);}}class z extends H{constructor(t,i,s,e,h){super(t,i,s,e,h),this.type=5;}_$AI(t,i=this){if((t=M(this,t,i,0)??A)===E)return;const s=this._$AH,e=t===A&&s!==A||t.capture!==s.capture||t.once!==s.once||t.passive!==s.passive,h=t!==A&&(s===A||e);e&&this.element.removeEventListener(this.name,this,s),h&&this.element.addEventListener(this.name,this,t),this._$AH=t;}handleEvent(t){"function"==typeof this._$AH?this._$AH.call(this.options?.host??this.element,t):this._$AH.handleEvent(t);}}class Z{constructor(t,i,s){this.element=t,this.type=6,this._$AN=void 0,this._$AM=i,this.options=s;}get _$AU(){return this._$AM._$AU}_$AI(t){M(this,t);}}const B=t.litHtmlPolyfillSupport;B?.(S,k),(t.litHtmlVersions??=[]).push("3.3.3");const D=(t,i,s)=>{const e=s?.renderBefore??i;let h=e._$litPart$;if(void 0===h){const t=s?.renderBefore??null;e._$litPart$=h=new k(i.insertBefore(c(),t),t,void 0,s??{});}return h._$AI(t),h};

/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: BSD-3-Clause
 */const s=globalThis;class i extends y$1{constructor(){super(...arguments),this.renderOptions={host:this},this._$Do=void 0;}createRenderRoot(){const t=super.createRenderRoot();return this.renderOptions.renderBefore??=t.firstChild,t}update(t){const r=this.render();this.hasUpdated||(this.renderOptions.isConnected=this.isConnected),super.update(t),this._$Do=D(r,this.renderRoot,this.renderOptions);}connectedCallback(){super.connectedCallback(),this._$Do?.setConnected(true);}disconnectedCallback(){super.disconnectedCallback(),this._$Do?.setConnected(false);}render(){return E}}i._$litElement$=true,i["finalized"]=true,s.litElementHydrateSupport?.({LitElement:i});const o=s.litElementPolyfillSupport;o?.({LitElement:i});(s.litElementVersions??=[]).push("4.2.2");

const fireEvent$1 = (node, type, detail, options) => {
    options = options || {};
    detail = detail === null || detail === undefined ? {} : detail;
    const event = new Event(type, {
        bubbles: options.bubbles === undefined ? true : options.bubbles,
        cancelable: Boolean(options.cancelable),
        composed: options.composed === undefined ? true : options.composed,
    });
    event.detail = detail;
    node.dispatchEvent(event);
    return event;
};

if (
    !customElements.get("ha-switch") &&
    customElements.get("paper-toggle-button")
) {
    customElements.define("ha-switch", customElements.get("paper-toggle-button"));
}

class MailAndPackagesCardEditor extends i {
    setConfig(config) {
        this._config = { ...config };
    }

    static get properties() {
        return {
            hass: {},
            _config: {}
        };
    }

    get _name() {
        return this._config.name || "";
    }

    get _updated() {
        return this._config.updated || "";
    }

    get _deliveries_message() {
        return this._config.deliveries_message || "";
    }

    get _packages_delivered() {
        return this._config.packages_delivered || "";
    }

    get _packages_in_transit() {
        return this._config.packages_in_transit || "";
    }

    get _fedex_packages() {
        return this._config.fedex_packages || "";
    }

    get _ups_packages() {
        return this._config.ups_packages || "";
    }

    get _usps_packages() {
        return this._config.usps_packages || "";
    }

    get _amazon_packages() {
        return this._config.amazon_packages || "";
    }

    get _walmart_packages() {
        return this._config.walmart_packages || "";
    }

    get _home_depot_packages() {
        return this._config.home_depot_packages || "";
    }

    get _usps_mail() {
        return this._config.usps_mail || "";
    }

    get _gif_sensor() {
        return this._config.gif_sensor || "";
    }

    get _camera_entity() {
        return this._config.camera_entity || "";
    }

    get _image() {
        return this._config.image !== false;
    }

    get _camera() {
        return this._config.camera !== false;
    }

    get _details() {
        return this._config.details !== false;
    }

    get _package_details() {
        return this._config.package_details !== false;
    }

    get _show_recently_delivered() {
        return this._config.show_recently_delivered !== false;
    }

    get _package_registry() {
        return this._config.package_registry || "";
    }

    render() {
        if (!this.hass || !this._config) {
            return b ``;
        }

        const entities = Object.keys(this.hass.states).filter(
            (eid) => eid.substr(0, eid.indexOf(".")) === "sensor"
        );

        const camera_entities = Object.keys(this.hass.states).filter(
            (eid) => eid.substr(0, eid.indexOf(".")) === "camera"
        );

        return b `
      <div class="card-config">
    Version: 0.10.0-beta.4
        <div>
          <paper-input
            label="Name"
            .value="${this._name}"
            .configValue="${"name"}"
            @value-changed="${this._valueChanged}"
          ></paper-input>
            <ha-switch
            .checked=${this._details}
            .configValue="${"details"}"
            @change="${this._valueChanged}"
            >Show Details</ha-switch>
            <ha-switch
            .checked=${this._package_details}
            .configValue=${"package_details"}
            @change=${this._valueChanged}
            >Show Package Tracking (when available)</ha-switch>
            <ha-switch
            .checked=${this._show_recently_delivered}
            .configValue=${"show_recently_delivered"}
            @change=${this._valueChanged}
            >Show Delivered Today</ha-switch>
            <paper-input
                label="Package Registry Sensor (optional)"
                .value=${this._package_registry}
                .configValue=${"package_registry"}
                @value-changed=${this._valueChanged}
            ></paper-input>
            <small>Leave blank to combine tracking records from all compatible mailboxes.</small>
          ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="Mail Updated Sensor"
                  .hass="${this.hass}"
                  .value="${this._updated}"
                  .configValue=${"updated"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="Mail Updated Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"updated"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._updated)}"
                  >
                    ${entities.map((updated) => {
                      return b`
                        <paper-item>${updated}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
          ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="Delivery Message Sensor"
                  .hass="${this.hass}"
                  .value="${this._deliveries_message}"
                  .configValue=${"deliveries_message"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="Delivery Message Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"deliveries_message"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._deliveries_message)}"
                  >
                    ${entities.map((deliveries_message) => {
                      return b`
                        <paper-item>${deliveries_message}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
         ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="Packages Delivered Sensor"
                  .hass="${this.hass}"
                  .value="${this._packages_delivered}"
                  .configValue=${"packages_delivered"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="Packages Delivered Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"packages_delivered"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._packages_delivered)}"
                  >
                    ${entities.map((packages_delivered) => {
                      return b`
                        <paper-item>${packages_delivered}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
          ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="Packages In Transit Sensor"
                  .hass="${this.hass}"
                  .value="${this._packages_in_transit}"
                  .configValue=${"packages_in_transit"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="Packages In Transit Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"packages_in_transit"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._packages_in_transit)}"
                  >
                    ${entities.map((packages_in_transit) => {
                      return b`
                        <paper-item>${packages_in_transit}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
              ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="FedEx Package Sensor"
                  .hass="${this.hass}"
                  .value="${this._fedex_packages}"
                  .configValue=${"fedex_packages"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="FedEx Package Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"fedex_packages"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._fedex_packages)}"
                  >
                    ${entities.map((fedex_packages) => {
                      return b`
                        <paper-item>${fedex_packages}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
              ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="UPS Package Sensor"
                  .hass="${this.hass}"
                  .value="${this._ups_packages}"
                  .configValue=${"ups_packages"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="UPS Package Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"ups_packages"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._ups_packages)}"
                  >
                    ${entities.map((ups_packages) => {
                      return b`
                        <paper-item>${ups_packages}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
              ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="USPS Package Sensor"
                  .hass="${this.hass}"
                  .value="${this._usps_packages}"
                  .configValue=${"usps_packages"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="USPS Package Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"usps_packages"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._usps_packages)}"
                  >
                    ${entities.map((usps_packages) => {
                      return b`
                        <paper-item>${usps_packages}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
              ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="Amazon Package Sensor"
                .hass="${this.hass}"
                .value="${this._amazon_packages}"
                .configValue=${"amazon_packages"}
                domain-filter="sensor"
                @change="${this._valueChanged}"
                allow-custom-entity
              ></ha-entity-picker>
            `
          : b`
              <paper-dropdown-menu
                label="Amazon Package Sensor"
                @value-changed="${this._valueChanged}"
                .configValue="${"amazon_packages"}"
              >
                <paper-listbox
                  slot="dropdown-content"
                  .selected="${entities.indexOf(this._amazon_packages)}"
                >
                  ${entities.map((amazon_packages) => {
                    return b`
                      <paper-item>${amazon_packages}</paper-item>
                    `;
                  })}
                </paper-listbox>
              </paper-dropdown-menu>
            `}
              ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="Walmart Package Sensor"
                .hass="${this.hass}"
                .value="${this._walmart_packages}"
                .configValue=${"walmart_packages"}
                domain-filter="sensor"
                @change="${this._valueChanged}"
                allow-custom-entity
              ></ha-entity-picker>
            `
          : b`
              <paper-dropdown-menu
                label="Walmart Package Sensor"
                @value-changed="${this._valueChanged}"
                .configValue="${"walmart_packages"}"
              >
                <paper-listbox
                  slot="dropdown-content"
                  .selected="${entities.indexOf(this._walmart_packages)}"
                >
                  ${entities.map((walmart_packages) => {
                    return b`
                      <paper-item>${walmart_packages}</paper-item>
                    `;
                  })}
                </paper-listbox>
              </paper-dropdown-menu>
            `}
              ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="Home Depot Package Sensor"
                .hass="${this.hass}"
                .value="${this._home_depot_packages}"
                .configValue=${"home_depot_packages"}
                domain-filter="sensor"
                @change="${this._valueChanged}"
                allow-custom-entity
              ></ha-entity-picker>
            `
          : b`
              <paper-dropdown-menu
                label="Home Depot Package Sensor"
                @value-changed="${this._valueChanged}"
                .configValue="${"home_depot_packages"}"
              >
                <paper-listbox
                  slot="dropdown-content"
                  .selected="${entities.indexOf(this._home_depot_packages)}"
                >
                  ${entities.map((home_depot_packages) => {
                    return b`
                      <paper-item>${home_depot_packages}</paper-item>
                    `;
                  })}
                </paper-listbox>
              </paper-dropdown-menu>
            `}
            ${customElements.get("ha-entity-picker")
          ? b`
              <ha-entity-picker
                label="USPS Mail Sensor"
                  .hass="${this.hass}"
                  .value="${this._usps_mail}"
                  .configValue=${"usps_mail"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="USPS Mail Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"usps_mail"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._usps_mail)}"
                  >
                    ${entities.map((usps_mail) => {
                      return b`
                        <paper-item>${usps_mail}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
          <ha-switch
            .checked=${this._image}
            .configValue="${"image"}"
            @change="${this._valueChanged}"
            >Show Image</ha-switch
          >
            ${customElements.get("ha-entity-picker")
          ? b`
              <ha-entity-picker
                label="GIF Sensor"
                  .hass="${this.hass}"
                  .value="${this._gif_sensor}"
                  .configValue=${"gif_sensor"}
                  domain-filter="sensor"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="GIF Sensor"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"gif_sensor"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${entities.indexOf(this._gif_sensor)}"
                  >
                    ${entities.map((gif_sensor) => {
                      return b`
                        <paper-item>${gif_sensor}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}

        <ha-switch
            .checked=${this._camera}
            .configValue="${"camera"}"
            @change="${this._valueChanged}"
            >Show Camera</ha-switch
          >

        ${customElements.get("ha-entity-picker")
            ? b`
                <ha-entity-picker
                label="Camera Entity"
                  .hass="${this.hass}"
                  .value="${this._camera_entity}"
                  .configValue=${"camera_entity"}
                  domain-filter="camera"
                  @change="${this._valueChanged}"
                  allow-custom-entity
                ></ha-entity-picker>
              `
            : b`
                <paper-dropdown-menu
                  label="Camera Entity"
                  @value-changed="${this._valueChanged}"
                  .configValue="${"camera_entity"}"
                >
                  <paper-listbox
                    slot="dropdown-content"
                    .selected="${camera_entities.indexOf(this._camera_entity)}"
                  >
                    ${camera_entities.map((camera_entity) => {
                      return b`
                        <paper-item>${camera_entity}</paper-item>
                      `;
                    })}
                  </paper-listbox>
                </paper-dropdown-menu>
              `}
        </div>
      </div>
    `;
    }

    _valueChanged(ev) {
        if (!this._config || !this.hass) {
            return;
        }
        const target = ev.target;
        if (this[`_${target.configValue}`] === (target.checked !== undefined ? target.checked : target.value)) {
            return;
        }
        if (target.configValue) {
            if (target.value === "") {
                const config = { ...this._config };
                delete config[target.configValue];
                this._config = config;
            } else {
                this._config = {
                    ...this._config,
          [target.configValue]: target.checked !== undefined ? target.checked : target.value,
                };
            }
        }
        fireEvent$1(this, "config-changed", {
            config: this._config
        });
    }

    static get styles() {
        return i$3 `
      ha-switch {
        padding-top: 16px;
      }
      .side-by-side {
        display: flex;
      }
      .side-by-side > * {
        flex: 1;
        padding-right: 4px;
      }
    `;
    }
}

if (!customElements.get("mail-and-packages-card-editor")) {
    customElements.define("mail-and-packages-card-editor", MailAndPackagesCardEditor);
}

const curDatetime = new Date();

curDatetime.getMonth().toString() + curDatetime.getDate().toString() + curDatetime.getFullYear().toString() + curDatetime.getHours().toString() + curDatetime.getMinutes().toString();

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

class MailAndPackagesCard extends i {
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
            return b ``;
        }

        this.numberElements = 0;

        const stateObj = this.hass.states[this._config.updated];

        if (!stateObj) {
            return b `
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
        return b `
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

        return b `
      <div class="details">

    ${this._config.name
    ? b`
    <div class="title"> ${this._config.name} </div>
    `
    : ""}

    <br>
    <ul class="items space-evenly">
    ${packages_delivered
    ? b`
    <li><span class="mail-ha-icon"><ha-icon icon="mdi:package"></ha-icon>
        </span>Deliveries: ${packages_delivered}</li>
    `
    : ""}
    ${packages_in_transit
    ? b`
    <li><span class="mail-ha-icon"><ha-icon icon="mdi:truck-delivery"></ha-icon>
    </span>In Transit: ${packages_in_transit}</li>
    `
    : ""}
    </ul>
    ${deliveries_message
    ? b`
    <p>${deliveries_message}</p>
    `
    : ""}
    <ul class="items space-center">
    ${usps_mail
        ? b`
        <li class="item"><span class="mail-ha-icon">
        <span class="mail-badge"><ha-icon icon="mdi:${mail_icon}"></ha-icon></span>
        </span><a href="https://informeddelivery.usps.com/" title="Open the USPS Informed Delivery site" target="_blank"><span class="no-break">Mail: ${usps_mail}</span></a></li>
            `
            : ""}
    ${usps_packages
        ? b`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.usps} alt="USPS logo" width="24" height="24">
            </span><a href="https://informeddelivery.usps.com/" title="Open the USPS Informed Delivery site" target="_blank"><span class="no-break">USPS: ${usps_packages}</span></a></li>
            `
            : ""}
    ${ups_packages
    ? b`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.ups} alt="UPS logo" width="24" height="24">
            </span><a href="https://www.ups.com/us/en/track/ups-my-choice" title="Open the UPS MyChoice site" target="_blank"><span class="no-break">UPS: ${ups_packages}</span></a></li>
        `
        : ""}
        ${fedex_packages
        ? b`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.fedex} alt="FedEx logo" width="24" height="24">
            </span><a href="https://www.fedex.com/en-us/tracking.html" title="Open the Fedex site" target="_blank"><span class="no-break">Fedex: ${fedex_packages}</span></a></li>
            `
            : ""}
    ${amazon_packages
    ? b`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.amazon} alt="Amazon logo" width="24" height="24">
            </span><a href="https://www.amazon.com/gp/css/order-history/" title="Open the Amazon site" target="_blank"><span class="no-break">Amazon: ${amazon_packages}</span></a></li>
            `
            : ""}
    ${walmart_packages !== false
    ? b`
        <li class="item"><span class="mail-ha-icon">
                <img class="carrier-logo" src=${CARRIER_LOGOS.walmart} alt="Walmart logo" width="24" height="24">
            </span><a href="https://www.walmart.com/orders" title="Open the Walmart site" target="_blank"><span class="no-break">Walmart: ${walmart_packages}</span></a></li>
            `
            : ""}
    ${home_depot_packages !== false
    ? b`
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
        return b`
        <div class="details">
            ${this._config.name ? b`<div class="title">${this._config.name}</div>` : ''}
            ${available ? b`
            <div class="summary-grid">
                <div><span>Tracked parcels active</span><strong>${counts.activeParcels}</strong></div>
                <div><span>Tracked parcels delivered today</span><strong>${counts.deliveredParcels}</strong></div>
                <div><span>Amazon orders active</span><strong>${counts.activeOrders}</strong></div>
                <div><span>Amazon delivery reports today</span><strong>${counts.orderDeliveries}</strong></div>
            </div>
            ${partial ? b`<p class="registry-note">Known records only · Some mailboxes unavailable.</p>` : ''}`
            : b`<p class="registry-note">Package tracking unavailable; counts not known.</p>`}
            <div class="registry-tiles" @click=${event => event.stopPropagation()}>
                ${mail !== undefined ? b`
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
                    return b`
                    <div class="registry-tile">
                        <button class="registry-filter" type="button"
                            aria-pressed=${String(this._packageFilter === key)}
                            aria-label=${'Filter details: ' + label + ', ' + detail}
                            @click=${() => this.togglePackageFilter(key)}>
                            ${CARRIER_LOGOS[key] ? b`<img class="carrier-logo" src=${CARRIER_LOGOS[key]} alt="" width="24" height="24">`
                                : b`<ha-icon icon="mdi:package-variant-closed"></ha-icon>`}
                            <span><strong>${label}</strong><small>${detail}</small></span>
                        </button>
                        <a class="registry-site" href=${url} target="_blank" rel="noopener noreferrer"
                            title=${'Open ' + label + ' website'} aria-label=${'Open ' + label + ' website'}>↗</a>
                    </div>`;
                }) : ''}
            </div>
            ${available && this._config.show_recently_delivered === false ? b`<small class="registry-note">Delivered rows are hidden from the detail list and carrier tiles.</small>` : ''}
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
        return b`
        <section class="package-registry" aria-label="Package tracking details" @click=${event => event.stopPropagation()}>
            <div class="registry-heading">
                <div>
                    <h2>Package tracking${filterLabel ? ' · ' + filterLabel : ''}</h2>
                </div>
                ${available ? b`<span class="registry-count">${tracking} shown ${tracking === 1 ? 'parcel' : 'parcels'} · ${orders} ${orders === 1 ? 'order' : 'orders'}</span>` : ''}
                ${filterLabel ? b`<button class="registry-clear" type="button" @click=${() => this.togglePackageFilter(this._packageFilter)}>Clear filter</button>` : ''}
            </div>
            ${available < total ? b`<p class="registry-note">${available === 0 ? 'Package tracking unavailable.' : 'Some mailbox tracking data is unavailable.'}</p>` : ''}
            ${available && !displayed.length
                ? b`<p class="registry-note">${filterLabel ? 'No matching tracked packages or orders.' : 'No tracked packages or orders.'}</p>` : ''}
            ${sections.map(([label, records]) => records.length ? b`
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
        return b`
        <li class="registry-item ${record.exception ? 'registry-exception' : ''}">
            <div class="registry-carrier">
                ${logo ? b`<img class="carrier-logo" src=${logo} alt="" width="24" height="24">`
                    : b`<ha-icon icon="mdi:package-variant-closed"></ha-icon>`}
            </div>
            <div class="registry-description">
                <div class="registry-primary">
                    <strong>${record.carrierLabel}${record.kind === 'order' ? ' order' : ''}</strong>
                    ${record.merchant && record.merchant.toLowerCase() !== record.carrierLabel.toLowerCase() ? b`<span> · ${record.merchant}</span>` : ''}
                </div>
                ${record.description ? b`<div class="registry-description-text">${record.description}</div>` : ''}
                <div class="registry-identifier">
                    ${record.kind === 'tracking' ? 'Tracking: ' : 'Order: '}
                    ${record.kind === 'tracking' && record.tracking_url ? b`<a href=${record.tracking_url} target="_blank" rel="noopener noreferrer">${record.identifier}</a>` : record.identifier}
                    ${orderUrl ? b`<a class="registry-order-link" href=${orderUrl} target="_blank" rel="noopener noreferrer">View order ↗</a>` : ''}
                </div>
            </div>
            <div class="registry-meta">
                <span class="registry-status">${record.exception ? 'Exception · ' : ''}${record.statusLabel}</span>
                ${record.status !== 'delivered' ? b`<span class="registry-eta">${eta ? 'ETA ' + eta : 'ETA unknown'}</span>` : ''}
            </div>
        </li>`;
    }

    renderImage(image) {
        const gif = this._config.gif_sensor;
        if (!image || image.length < 2 || !gif || gif.length < 2) {
            return b ``;
        }
        
        const gif_sensor = this.hass.states[gif]?.state;
        if (!gif_sensor || gif_sensor === 'unknown' || gif_sensor === 'unavailable') {
            return b ``;
        }
        this.hass.selectedLanguage || this.hass.language;

        this.numberElements++;
        return b `
      <img class="MailImg clear" src="${gif_sensor}" />
    `;
    }

    renderCamera(camera) {
        const camera_entity = this._config.camera_entity;
        if (!camera || camera.length === 0 || !camera_entity || camera_entity.length === 0) {
            return b ``;
        }

        const cameraObjt = this.hass.states[camera_entity];
        const camera_url = cameraObjt?.attributes?.entity_picture;
        if (!camera_url || cameraObjt.state === 'unknown' || cameraObjt.state === 'unavailable') {
            return b ``;
        }
        const separator = camera_url.includes('?') ? '&' : '?';

        this.hass.selectedLanguage || this.hass.language;

        this.numberElements++;
        return b `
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
        return b `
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
