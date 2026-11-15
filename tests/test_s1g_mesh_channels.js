/* Run from the repository root with node or gjs. Exercises the real widget. */
'use strict';

const sourcePath = typeof require === 'function' ? process.argv[2] : ARGV[0];
const filename = sourcePath || 'modules/luci-base/htdocs/luci-static/resources/tools/widgets.js';
const source = typeof require === 'function'
	? require('node:fs').readFileSync(filename, 'utf8')
	: new TextDecoder().decode(imports.gi.Gio.File.new_for_path(filename).load_contents(null)[1]);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const equal = (actual, expected, message) => assert(JSON.stringify(actual) === JSON.stringify(expected),
	`${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
const base = { extend: methods => methods };
let config;
const uci = {
	get: (file, section, key) => config[section]?.[key],
	set: (file, section, key, value) => { config[section][key] = value; },
	sections: (file, type) => Object.values(config).filter(section => section['.type'] === type),
};
const deps = {
	L: { Class: base, hasSystemFeature: () => true },
	form: { Value: base, ListValue: base, DummyValue: base },
	rpc: { declare: () => () => {} }, uci,
	E: (tag, attributes) => attributes,
};
const widget = new Function(...Object.keys(deps), source)(...Object.values(deps)).WifiFrequencyValue;

// Model HTML select semantics, including clearing a value absent from options.
class Select {
	constructor() { this.options = []; this.selectedIndex = -1; this.parentNode = { style: {} }; }
	add(option) { this.options.push(option); if (this.selectedIndex < 0) this.selectedIndex = 0; }
	remove(index) { this.options.splice(index, 1); this.selectedIndex = this.options.length ? 0 : -1; }
	get value() { return this.options[this.selectedIndex]?.value || ''; }
	set value(value) { this.selectedIndex = this.options.findIndex(option => option.value === value); }
}
const channelMap = {};
for (const country of ['EU', 'GB', 'US']) {
	channelMap[country] = {};
	for (const channel of ['1', '3', '5', '7', '9', '2', '6'])
		channelMap[country][channel] = { bw: ['2', '6'].includes(channel) ? '2' : '1',
			s1g_chan: channel, centre_freq_mhz: 863 + Number(channel) / 2 };
}
function setup(country, mode, channel = 'auto', width = '1') {
	config = {
		radio1: { '.type': 'wifi-device', type: 'morse', country, channel, s1g_chanbw: width },
		mesh: { '.type': 'wifi-iface', device: 'radio1', mode },
	};
	const fields = {};
	for (const name of ['mode', 'band', 'channel', 'htmode', 's1g-width', 's1g-prim-chan-width', 's1g-prim-1mhz-chan-index'])
		fields['.' + name] = new Select();
	const elem = { dataset: {}, querySelector: selector => fields[selector] };
	const instance = Object.assign({}, widget, {
		halowChannelMap: channelMap, disableACS: false,
		formatChannel: (channel, frequency) => `${channel} (${frequency} MHz)`,
		map: { checkDepends() {}, findElement: () => elem }, cbid: () => 'frequency',
	});
	return { instance, elem, fields, initialize: () => instance.setInitialValues('radio1', elem) };
}
const values = select => select.options.map(option => option.value);

for (const country of ['EU', 'GB']) {
	for (const [oldChannel, oldWidth] of [['auto', '1'], ['5', '1'], ['2', '2'], ['99', '1'], ['', '2']]) {
		const { instance, elem, fields, initialize } = setup(country, 'mesh', oldChannel, oldWidth);
		initialize();
		equal(values(fields['.s1g-width']), ['1'], `${country} mesh offers only 1 MHz`);
		equal(values(fields['.channel']), ['1', '3', '5', '7', '9'], `${country} mesh offers fixed channels`);
		equal(fields['.channel'].value, '5', `${country} preserves valid channel or repairs invalid/auto`);
		instance.write('radio1', instance.formvalue('radio1'));
		equal(config.radio1.channel, '5', 'save writes fixed channel');
		equal(channelMap[country][config.radio1.channel].bw, '1', 'saved channel implies 1 MHz');
		initialize();
		equal(fields['.channel'].value, '5', 'reload retains fixed channel after width is inferred');
		fields['.channel'].value = '7';
		instance.write('radio1', instance.formvalue('radio1'));
		initialize();
		equal(fields['.channel'].value, '7', 'user channel choice survives save/reload');
	}
	for (const mode of ['ap', 'sta']) {
		const { fields, initialize } = setup(country, mode);
		initialize();
		equal(values(fields['.channel']), ['auto'], `${country} ${mode} retains ACS policy`);
		equal(values(fields['.s1g-width']), ['2', '1'], `${country} ${mode} widths unchanged`);
	}
}

const disabled = setup('EU', 'mesh');
config.mesh.disabled = '1';
disabled.initialize();
equal(values(disabled.fields['.channel']), ['auto'], 'disabled mesh does not change AP/STA policy');
const otherRadio = setup('EU', 'ap');
config.mesh.device = 'radio0'; config.mesh.mode = 'mesh';
otherRadio.initialize();
equal(values(otherRadio.fields['.channel']), ['auto'], 'mesh on another radio does not change policy');

const us = setup('US', 'mesh', 'auto');
us.initialize();
assert(values(us.fields['.channel']).includes('auto'), 'US ACS behavior unchanged');
assert(values(us.fields['.channel']).includes('5'), 'US fixed channels retained');
us.instance.toggleS1gCountry('radio1', 'EU');
equal(values(us.fields['.channel']), ['1', '3', '5', '7', '9'], 'country change rebuilds EU mesh choices');
equal(us.fields['.s1g-width'].value, '1', 'country change selects EU 1 MHz');
assert(us.fields['.channel'].value !== 'auto', 'country change removes auto');

const noACS = setup('EU', 'mesh');
noACS.instance.disableACS = true;
noACS.initialize();
equal(values(noACS.fields['.channel']), ['1', '3', '5', '7', '9'], 'fixed mesh works with ACS disabled');

if (typeof print === 'function') print('PASS: EU/GB mesh channel selection, save/reload, country changes and AP/STA/US isolation');
else console.log('PASS: EU/GB mesh channel selection, save/reload, country changes and AP/STA/US isolation');
