import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { localToday } from '../src/package-registry.js';
const today = localToday(new Date());

const window = new Window({ url: 'http://homeassistant.test/' });
for (const name of ['window', 'document', 'customElements', 'HTMLElement', 'Document', 'DocumentFragment', 'ShadowRoot', 'CSSStyleSheet', 'Event', 'CustomEvent', 'Node']) {
    Object.defineProperty(globalThis, name, { value: name === 'window' ? window : window[name], configurable: true });
}
// No Home Assistant rendering class is registered: the bundle must supply its own Lit.
window.customElements.define('ha-entity-picker', class extends window.HTMLElement {});
await import('../dist/Home-Assistant-Mail-And-Packages-Custom-Card.js');
const card = document.createElement('mail-and-packages-card');
assert.equal(window.customCards.find(c => c.type === 'mail-and-packages-card').name,'Mail and Packages');
assert.equal(card.constructor.getStubConfig({states:{'sensor.example_mail_updated':{}}}).updated, 'sensor.example_mail_updated');
const config = {
    updated: 'sensor.imap_gmail_com_mail_updated', image: false,
    usps_mail: 'sensor.mail', usps_packages: 'sensor.usps', ups_packages: 'sensor.ups',
    fedex_packages: 'sensor.fedex', amazon_packages: 'sensor.amazon',
    walmart_packages: 'sensor.walmart', home_depot_packages: 'sensor.home_depot',
    camera_entity: 'camera.mail',
};
const states = Object.fromEntries(Object.entries({
    'sensor.imap_gmail_com_mail_updated':'today', 'sensor.mail':'1', 'sensor.usps':'0',
    'sensor.ups':'0', 'sensor.fedex':'2', 'sensor.amazon':'0', 'sensor.walmart':'0', 'sensor.home_depot':'0'
}).map(([id, state]) => [id, {state}]));
states['camera.mail'] = {state:'idle', attributes:{entity_picture:'/api/camera_proxy/mail?token=test'}};
card.setConfig(config);
card.hass = {states};
document.body.append(card);
await card.updateComplete;
const labels = ['Mail: 1','USPS: 0','UPS: 0','Fedex: 2','Amazon: 0','Walmart: 0','Home Depot: 0'];
assert.deepEqual([...card.shadowRoot.querySelectorAll('a span')].map(e => e.textContent), labels);
assert.equal(card.shadowRoot.querySelectorAll('li.item ha-icon').length, 1);
assert.equal(card.shadowRoot.querySelector('.mail-badge ha-icon').getAttribute('icon'), 'mdi:mailbox-open-up');
assert.ok(card.shadowRoot.querySelector('style').textContent.includes('background: #29438d'));
card.hass = {...card.hass, states:{...card.hass.states, 'sensor.mail':{state:'0'}}};
await card.updateComplete;
assert.equal(card.shadowRoot.querySelector('.mail-badge ha-icon').getAttribute('icon'), 'mdi:mailbox-outline');
assert.ok(card.shadowRoot.textContent.includes('Mail: 0'));
card.hass = {states};
await card.updateComplete;
const logos = [...card.shadowRoot.querySelectorAll('img.carrier-logo')];
assert.deepEqual(logos.map(e => e.alt), ['USPS logo', 'UPS logo', 'FedEx logo', 'Amazon logo', 'Walmart logo', 'Home Depot logo']);
for (const logo of logos) {
    assert.match(logo.getAttribute('src'), /^data:image\/(png|svg\+xml);base64,/);
    assert.equal(logo.width, 24);
    assert.equal(logo.height, 24);
}
assert.equal(card.shadowRoot.querySelector('img.MailImg').getAttribute('src'), '/api/camera_proxy/mail?token=test&interval=30');
assert.equal(card.shadowRoot.querySelector('a[title="Open the UPS MyChoice site"]').getAttribute('href'), 'https://www.ups.com/us/en/track/ups-my-choice');
let renderCount = 0;
const render = card.render.bind(card);
card.render = () => { renderCount++; return render(); };
card.hass = {...card.hass, states:{...card.hass.states, 'sensor.unrelated':{state:'1'}}};
await card.updateComplete;
assert.equal(renderCount, 0);
card.hass = {...card.hass, states:{...card.hass.states, 'sensor.fedex':{state:'3'}}};
await card.updateComplete;
assert.equal(renderCount, 1);
assert.ok(card.shadowRoot.textContent.includes('Fedex: 3'));
card.hass = {...card.hass, states:{...card.hass.states, 'sensor.fedex':undefined, 'camera.mail':undefined}};
await card.updateComplete;
assert.ok(card.shadowRoot.textContent.includes('Fedex: unavailable'));
assert.equal(card.shadowRoot.querySelector('img.MailImg'), null);
card.hass = {...card.hass, states:{...card.hass.states, 'sensor.fedex':{state:'2'}, 'camera.mail':{state:'idle', attributes:{entity_picture:'/new-picture'}}}};
await card.updateComplete;
assert.equal(card.shadowRoot.querySelector('img.MailImg').getAttribute('src'), '/new-picture?interval=30');
let clicked;
card.addEventListener('hass-more-info', event => clicked = event.detail.entityId);
card.shadowRoot.querySelector('ha-card').click();
assert.equal(clicked, config.updated);
// Synthetic, fictitious email-derived package registry fixtures.
const parcel = {
    id:'ups:tracking:DEMO123', carrier:'ups', kind:'tracking', identifier:'DEMO123',
    tracking_number:'DEMO123', status:'out_for_delivery', exception:false,
    merchant:'example.test', description:'<img src="https://attacker.test/tracking">',
    tracking_url:'https://www.ups.com/track?tracknum=DEMO123'
};
const order = {
    id:'amazon:order:DEMO-ORDER', carrier:'amazon', kind:'order', identifier:'DEMO-ORDER',
    status:'detected', tracking_url:'javascript:alert(1)'
};
const delivered = {
    id:'dhl:tracking:DEMO456', carrier:'dhl', kind:'tracking', identifier:'DEMO456',
    status:'delivered', status_date:today, tracking_url:'https://www.dhl.com/track'
};
const fixture = {state:'1', attributes:{source:'email_notifications', packages:[parcel,order,delivered], active_orders:1, recently_delivered:1}};
const previous = card.hass;
assert.equal(card.shadowRoot.querySelector('.package-registry'), null);
card.hass = {...previous, states:{...previous.states,'sensor.package_registry':fixture,'sensor.second_registry':fixture}};
await card.updateComplete;
assert.equal(card.shadowRoot.querySelectorAll('.registry-item').length, 3);
assert.ok(card.shadowRoot.textContent.includes('Tracked parcels active'));
assert.ok(card.shadowRoot.textContent.includes('2 shown parcels'));
assert.ok(card.shadowRoot.textContent.includes('Amazon order'));
assert.ok(card.shadowRoot.textContent.includes('Delivered today'));
assert.ok(card.shadowRoot.textContent.includes('<img src="https://attacker.test/tracking">'));
assert.equal(card.shadowRoot.querySelector('img[src="https://attacker.test/tracking"]'), null);
assert.equal(card.shadowRoot.querySelector('a[href^="javascript:"]'), null);
const link = card.shadowRoot.querySelector('a[href="https://www.ups.com/track?tracknum=DEMO123"]');
assert.equal(link.rel, 'noopener noreferrer');
clicked = undefined;
link.dispatchEvent(new Event('click', {bubbles:true, cancelable:true}));
assert.equal(clicked, undefined);
const filters = () => [...card.shadowRoot.querySelectorAll('.registry-filter')];
const filter = name => filters().find(button => button.getAttribute('aria-label').startsWith('Filter details: '+name+','));
filter('UPS').click();
await card.updateComplete;
assert.equal(card.shadowRoot.querySelectorAll('.registry-item').length,1);
assert.equal(filter('UPS').getAttribute('aria-pressed'),'true');
assert.equal(clicked,undefined);
filter('UPS').click();
await card.updateComplete;
assert.equal(card.shadowRoot.querySelectorAll('.registry-item').length,3);
filter('Amazon').click();
await card.updateComplete;
assert.equal(card.shadowRoot.querySelectorAll('.registry-item').length,1);
assert.ok(card.shadowRoot.querySelector('.registry-heading h2').textContent.includes('Amazon'));
card.shadowRoot.querySelector('.registry-clear').click();
await card.updateComplete;
assert.equal(card.shadowRoot.querySelectorAll('.registry-item').length,3);
assert.equal(filter('Amazon').getAttribute('aria-pressed'),'false');
assert.equal(card.shadowRoot.querySelector('a.registry-site[aria-label="Open UPS website"]').rel,'noopener noreferrer');
card.setConfig({...config,show_recently_delivered:false});
await card.updateComplete;
assert.equal(card.shadowRoot.querySelectorAll('.registry-item').length, 2);
card.setConfig({...config,package_details:false});
await card.updateComplete;
assert.equal(card.shadowRoot.querySelector('.package-registry'), null);
assert.ok(card.shadowRoot.textContent.includes('Fedex: 2'));
card.setConfig(config);
await card.updateComplete;
card.hass = previous;
await card.updateComplete;
assert.equal(card.shadowRoot.querySelector('.package-registry'), null);
// Synthetic shape mirrors the reported discrepancy: two order delivery
// reports, one tracked parcel delivered, one active order; no true total.
const order1 = {...order, identifier:'000-0000000-0000000', id:'amazon:order:000-0000000-0000000', status:'in_transit'};
const order2 = {...order, identifier:'000-0000000-0000001', id:'amazon:order:000-0000000-0000001', status:'delivered',status_date:today};
const order3 = {...order, identifier:'000-0000000-0000002', id:'amazon:order:000-0000000-0000002', status:'delivered',status_date:today};
const deliveredUps = {...parcel, status:'delivered',status_date:today, merchant:'example.test'};
const olderFedex = {id:'fedex:tracking:OLD-DELIVERY',carrier:'fedex',kind:'tracking',identifier:'OLD-DELIVERY',status:'delivered',status_date:'2020-01-01'};
const olderOrder = {...order2,identifier:'000-0000000-0000003',id:'amazon:order:000-0000000-0000003',status_date:'2020-01-01'};
const current = {...fixture, attributes:{...fixture.attributes,packages:[order1,order2,order3,deliveredUps,olderFedex,olderOrder]}};
const conflicting = {...previous.states,'sensor.packages_delivered':{state:'7'},'sensor.home_depot':{state:'3'},
    'sensor.package_registry':current,'sensor.second_registry':current};
card.setConfig({...config,packages_delivered:'sensor.packages_delivered'});
card.hass = {states:conflicting};
await card.updateComplete;
const summary = () => Object.fromEntries([...card.shadowRoot.querySelectorAll('.summary-grid > div')].map(el=>[el.querySelector('span').textContent,el.querySelector('strong').textContent]));
assert.deepEqual(summary(), {'Tracked parcels active':'0','Tracked parcels delivered today':'1','Amazon orders active':'1','Amazon delivery reports today':'2'});
assert.equal(filter('Home Depot'),undefined);
assert.equal(filter('FedEx'),undefined);
assert.ok(!card.shadowRoot.textContent.includes('OLD-DELIVERY'));
assert.ok(!card.shadowRoot.textContent.includes('Not live carrier tracking'));
assert.ok(!card.shadowRoot.textContent.includes('Email-derived records'));
assert.ok(!card.shadowRoot.textContent.includes('not an exact physical parcel total'));
assert.equal(filter('Amazon').querySelector('small').textContent, '3 orders');
assert.equal(filter('UPS').querySelector('small').textContent,'1 parcel');
assert.equal(card.shadowRoot.querySelectorAll('.registry-order-link').length,3);
assert.equal(card.shadowRoot.querySelector('.registry-order-link').getAttribute('href'),'https://www.amazon.com/gp/your-account/order-details?orderID=000-0000000-0000000');
filter('Amazon').click();
await card.updateComplete;
assert.equal(card.shadowRoot.querySelectorAll('.registry-item').length,3);
assert.equal(card.shadowRoot.querySelectorAll('.registry-section').length,2);
card.shadowRoot.querySelector('.registry-clear').click();
await card.updateComplete;
card.hass = {states:{...conflicting,'sensor.second_registry':{state:'unavailable'}}};
await card.updateComplete;
assert.ok(card.shadowRoot.textContent.includes('Known records only'));
// An unavailable compatible entity with all registry attributes gone must
// not fall back to the unrelated 7-delivery / Home Depot legacy totals.
card.hass = {states:{...conflicting,'sensor.package_registry':{state:'unavailable'},'sensor.second_registry':{state:'unavailable'}}};
await card.updateComplete;
assert.equal(card.shadowRoot.querySelector('.summary-grid'),null);
assert.ok(card.shadowRoot.textContent.includes('counts not known'));
assert.equal(card.shadowRoot.querySelector('.registry-count'),null);
assert.equal(filters().length,0);
assert.ok(!card.shadowRoot.textContent.includes('Deliveries: 7'));
card.setConfig({...config,package_details:false,packages_delivered:'sensor.packages_delivered'});
await card.updateComplete;
assert.ok(card.shadowRoot.textContent.includes('Deliveries: 7'));
assert.ok(card.shadowRoot.textContent.includes('Home Depot: 3'));
card.setConfig(config);
card.hass = previous;
await card.updateComplete;
const editor = await card.constructor.getConfigElement();
editor.hass = card.hass;
document.body.append(editor);
await editor.updateComplete;
assert.equal(editor.shadowRoot.querySelector('.card-config'), null);
editor.setConfig(config);
await editor.updateComplete;
const picker = [...editor.shadowRoot.querySelectorAll('ha-entity-picker')].find(e => e.configValue === 'walmart_packages');
assert.ok(picker);
assert.equal(picker.value, 'sensor.walmart');
let changed;
editor.addEventListener('config-changed', event => changed = event.detail.config);
picker.value = 'sensor.new_walmart';
picker.dispatchEvent(new Event('change'));
await editor.updateComplete;
assert.equal(changed.walmart_packages, 'sensor.new_walmart');
assert.equal(config.walmart_packages, 'sensor.walmart');
assert.equal(editor.shadowRoot.querySelector('ha-switch').checked, true);
console.log('Bundled Lit DOM checks passed: carrier logos, layout, reactive updates, recovery, clicks, and editor');
await window.happyDOM.close();
