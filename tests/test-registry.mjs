import assert from 'node:assert/strict';
import { packageGroups, registryEntities, safeTrackingUrl, localToday, amazonOrderUrl, retailerKey, registrySummary, filterRecords } from '../src/package-registry.js';

const today = '2026-12-31';
const now = new Date('2027-01-01T02:00:00Z'); // still Dec 31 in HA's timezone
const example = (carrier, kind, identifier, status, extra = {}) => ({
    id: `${carrier}:${kind}:${identifier}`, carrier, kind, identifier,
    tracking_number: kind === 'tracking' ? identifier : null,
    status, status_date: '2026-12-31T10:00:00Z', source: 'email_notifications', ...extra
});
const sensor = packages => ({ state: '1', attributes: { source: 'email_notifications', packages } });
const a = example('ups', 'tracking', 'DEMO1', 'in_transit', {eta: today});
const b = example('fedex', 'tracking', 'DEMO2', 'out_for_delivery', {eta: today});
const c = example('usps', 'tracking', 'DEMO3', 'in_transit', {eta: '2027-01-02', exception: true});
const d = example('amazon', 'order', 'TESTORDER', 'detected', {eta: today});
const deliveredOrder = example('amazon', 'order', 'TESTORDER-2', 'delivered');
const e = example('dhl', 'tracking', 'DEMO4', 'delivered');
const old = example('fedex', 'tracking', 'OLDPARCEL', 'delivered', {status_date:'2026-12-30'});
const oldAmazon = example('amazon','order','OLDORDER','delivered',{status_date:'2026-12-30T18:00:00Z'});
const missingDate = example('ups','tracking','NODATE','delivered',{status_date:undefined});
const f = example('ontrac', 'tracking', 'DEMO5', 'detected', {eta: 'not-a-date'});
const states = {
    'sensor.alpha': sensor([a, b, c, d, e, f, deliveredOrder, old, oldAmazon, missingDate, null]),
    'sensor.beta': sensor([
        {...a, status: 'detected', status_date: '2026-12-30T10:00:00Z', merchant:'Fictional Store', description:'Demo item', tracking_url:'https://www.ups.com/track'},
        {...d, status: 'delivered', status_date:'2026-12-30T10:00:00Z'},
        {...b, status: 'in_transit'}, // equal time, weaker
        {...e, status: 'in_transit', status_date: '2026-12-31T12:00:00Z'},
        {...f, id: 'invalid'},
        {...old,status:'in_transit',status_date:'2026-12-29'},
        {...a, kind:'order', id:'ups:order:DEMO1'}
    ]),
    'sensor.other': {state:'1', attributes:{packages:[a]}},
    'binary_sensor.not_registry': sensor([a])
};
const hass = { states, config: {time_zone: 'America/Chicago'} };
assert.equal(localToday(now, hass.config.time_zone), today);
assert.deepEqual(registryEntities(hass, {}), ['sensor.alpha', 'sensor.beta']);
assert.deepEqual(registryEntities(hass, {package_registry:'sensor.beta'}), ['sensor.beta']);
assert.deepEqual(registryEntities(hass, {package_details:false}), []);
assert.equal(packageGroups(hass, {package_details:false}, now), null);
assert.equal(packageGroups({states:{}}, {}, now), null);
const result = packageGroups(hass, {}, now);
assert.deepEqual(result.groups.today.map(x=>x.id), [a.id]);
assert.deepEqual(result.groups.attention.map(x=>x.id), [c.id, b.id]);
assert.deepEqual(result.groups.orders.map(x=>x.id), [d.id]);
assert.equal(result.groups.orders[0].tracking_number, null);
assert.deepEqual(result.groups.delivered.map(x=>x.id), [deliveredOrder.id, e.id]);
assert.equal(result.groups.delivered[0].statusLabel,'Delivery reported');
assert.ok(!Object.values(result.groups).flat().some(x=>[old.id,oldAmazon.id,missingDate.id].includes(x.id)));
const midnight = packageGroups(hass, {}, new Date('2027-01-01T06:00:01Z'));
assert.equal(midnight.groups.delivered.length,0);
const dateOnly = example('fedex','tracking','TODAYDATE','delivered',{status_date:today});
const dateOnlyResult = packageGroups({states:{'sensor.alpha':sensor([dateOnly])},config:hass.config},{},now);
assert.equal(dateOnlyResult.groups.delivered.length,1);
assert.equal(result.groups.today[0].merchant,'Fictional Store');
assert.equal(result.groups.today[0].description,'Demo item');
assert.equal(result.groups.today[0].tracking_url,'https://www.ups.com/track');
assert.deepEqual(result.groups.transit.map(x=>x.id), [f.id]);
assert.equal(result.groups.transit[0].eta, null);
assert.equal(result.available, 2);
assert.deepEqual(registrySummary(result.groups),{activeParcels:4,deliveredParcels:1,activeOrders:1,orderDeliveries:1});
const orderNum = '000-0000000-0000000';
assert.equal(amazonOrderUrl({...d,identifier:orderNum}), 'https://www.amazon.com/gp/your-account/order-details?orderID='+orderNum);
for (const identifier of ['x',orderNum+'&redirect=evil',orderNum+'\n','https://example.com','<img/>']) assert.equal(amazonOrderUrl({...d,identifier}),null);
assert.equal(amazonOrderUrl({...a,identifier:orderNum}),null);
assert.equal(retailerKey({...a,merchant:'shipping.homedepot.com'}),'home_depot');
assert.equal(retailerKey({...a,merchant:'walmart.com'}),'walmart');
for (const merchant of ['Home Depot','notwalmart.com','walmart.com.example.net','user@walmart.com']) assert.equal(retailerKey({...a,merchant}),null);
assert.deepEqual(filterRecords([a,{...b,merchant:'shipping.homedepot.com'}],'home_depot'),[{...b,merchant:'shipping.homedepot.com'}]);
assert.deepEqual(filterRecords([a,b],'fedex'),[b]);
const newer = packageGroups({states:{...states, 'sensor.beta':sensor([{...a, status:'in_transit', eta:'2027-01-03', status_date:'2026-12-31T12:00:00Z'}])}}, {}, now);
assert.equal(newer.groups.transit.find(x=>x.id===a.id).eta, '2027-01-03');
const unavailable = packageGroups({states:{'sensor.alpha':{...states['sensor.alpha'],state:'unavailable'}}}, {}, now);
assert.equal(unavailable.available, 0);
assert.equal(unavailable.groups.today.length, 0);
assert.equal(packageGroups({states:{}},{package_registry:'sensor.missing'},now).available,0);
assert.equal(packageGroups({states:{'sensor.example_package_registry':{state:'unavailable'}}},{},now).available,0);
assert.equal(packageGroups({states:{'sensor.bad':{state:'0',attributes:{source:'email_notifications'}}}},{},now).available,0);
for (const url of ['http://www.ups.com/track', 'javascript:alert(1)', 'https://www.ups.com.attacker.test', 'https://www.ups.com@attacker.test', 'https://user@www.ups.com', 'https://www.ups.com:8443/track', 'https://www.fedex.com/track']) {
    assert.equal(safeTrackingUrl({...a, tracking_url:url}), null);
}
assert.equal(safeTrackingUrl({...a, tracking_url:'https://www.ups.com/track?tracknum=DEMO1'}), 'https://www.ups.com/track?tracknum=DEMO1');
console.log('Package grouping, cross-mailbox deduplication, HA timezone, and URL safety checks passed');
