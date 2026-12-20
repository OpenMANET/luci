'use strict';
'require ui';
'require form';
'require network';
'require firewall';
'require fs';
'require uci';
'require rpc';
'require dom';
'require halow';

const DEFAULT_S1G_COUNTRY = 'US';
const MORSE_NATIVE_S1G_MODULE = 'mm81x';
const WORLD_COUNTRY = '00';


/**
 * Get users found in `/etc/passwd`.
 * @returns {string[]}
 */
function getUsers() {
    return fs.lines('/etc/passwd').then(function(lines) {
        return lines.map(function(line) { return line.split(/:/)[0] });
    });
}

/**
 * Get users found in `/etc/group`.
 * @returns {string[]}
 */
function getGroups() {
    return fs.lines('/etc/group').then(function(lines) {
        return lines.map(function(line) { return line.split(/:/)[0] });
    });
}

/**
 * Get bridge devices or Layer 3 devices of a network object.
 * @param {object} network
 * @returns {string[]}
 */
function getDevices(network) {
	if (network.isBridge()) {
		var devices = network.getDevices();
		return devices ? devices : [];
	} else {
		return L.toArray(network.getL3Device());
	}
}
var CBIWifiFrequencyValue = form.Value.extend({
	/**
	 * Disable auto channel selection option (ACS).
	 *
	 * If set to true, auto will not be presented as an option.
	 *
	 * @name widgets.WifiFrequencyValue.prototype#disableACS
	 * @type boolean
	 */

	__init__: function() {
		this.super('__init__', arguments);
		this.disableACS = false;

		// The country currently loaded into the driver as reported by iwinfo,
		// which is not necessarily the configured country. Set for all device
		// types, but null if the driver reports no real country (i.e. '00').
		this.activeCountry = null;

		this.dataPromises = {};
	},

	callFrequencyList: rpc.declare({
		object: 'iwinfo',
		method: 'freqlist',
		params: [ 'device' ],
		expect: { results: [] }
	}),

	callCountryList: rpc.declare({
		object: 'iwinfo',
		method: 'countrylist',
		params: [ 'device' ],
		expect: { results: [] }
	}),

	callSwitchWifiDriverStatus: rpc.declare({
		object: 'switch_wifi_driver',
		method: 'status',
		params: [],
		expect: { },
	}),

	isNativeS1G: function(section_id) {
		return uci.get('wireless', section_id, 'type') === 'mac80211' && uci.get('wireless', section_id, 'band') === 's1g';
	},

	getCurrentMorseDriver: function() {
		return this.switchWifiDriverStatus?.now_active;
	},

	getCurrentHalowChannels: function(elem) {
		return this.halowChannels.getMap(
			this.s1gCountry(elem),
			elem.querySelector('.s1g-chzn').value,
		);
	},

	load: function(section_id) {
		if (this.ucisection) {
			section_id = this.ucisection;
		}

		// Only do the RPC calls once; subsequent loads should just
		// redo the widget, and not hit the backend.
		// This is useful because our config pages often assume that
		// a load is a cheap operation that will just hit the UCI cache,
		// and so it's 'safe' to do it quite frequently.
		return (this.dataPromises[section_id] ??= Promise.all([
			network.getWifiDevice(section_id),
			this.callFrequencyList(section_id),
			this.callCountryList(section_id),
			halow.loadChannels(),
			L.resolveDefault(this.callSwitchWifiDriverStatus(), null),
		])).then(L.bind(function(data) {
			this.halowChannels = data[3];
			this.switchWifiDriverStatus = data[4];

			// The country the driver is currently using, which is not necessarily
			// the configured one. '00' means the driver has no real country, in
			// which case we can't tell whether ours was applied or not.
			const activeCountry = data[2].find(c => c.active);
			this.activeCountry = (activeCountry && activeCountry.iso3166 !== WORLD_COUNTRY)
				? activeCountry.iso3166 : null;

			this.channels = {
				'2g': (L.hasSystemFeature('hostapd', 'acs') && !this.disableACS) ? [ 'auto', 'auto', true ] : [],
				'5g': (L.hasSystemFeature('hostapd', 'acs')  && !this.disableACS) ? [ 'auto', 'auto', true ] : [],
				'6g': (L.hasSystemFeature('hostapd', 'acs') && !this.disableACS) ? [ 'auto', 'auto', true ] : [],
				'60g': [],
				// ACS is enabled for native S1G if it's NOT using our native morse driver
				// This is not used by our default morse driver
				's1g': (L.hasSystemFeature('hostapd', 'acs') &&
						this.isNativeS1G(section_id) &&
						this.getCurrentMorseDriver() !== MORSE_NATIVE_S1G_MODULE &&
						!this.disableACS)
						? [ 'auto', 'auto', true ] : [],
			};

			// s1g is a problem because the driver doesn't like telling us information until it's loaded
			// with the correct country, and there's a lot of variability between countries.
			// For now, we just use the channel map, and filter on available channels if presented
			// to cover them being disabled by the BCF (based on the current country).
			// Note that if no s1g channels were added here, we'd also have the issue that
			// s1g would be added to the <select> so that setting band.value to s1g would fail,
			// which leads to defaulting to 11a (see write:).
			if (uci.get('wireless', section_id, 'type') == 'morse') {
				if (activeCountry) {
					const activeChannels = new Set(data[1].map(chanInfo => chanInfo.channel));
					this.halowChannels.restrict(
						activeCountry.code, uci.get('wireless', section_id, 's1g_chzn'), activeChannels
					);
				}
				return;
			}

			this.indoorChannels = {};

			for (var i = 0; i < data[1].length; i++) {
				var band;

				if (data[1][i].mhz >= 2412 && data[1][i].mhz <= 2484)
					band = '2g';
				else if (data[1][i].mhz >= 5160 && data[1][i].mhz <= 5885)
					band = '5g';
				else if (data[1][i].mhz >= 5925 && data[1][i].mhz <= 7125)
					band = '6g';
				else if (data[1][i].mhz >= 58320 && data[1][i].mhz <= 69120)
					band = '60g';
				else if (data[1][i].mhz >= 800 && data[1][i].mhz <= 1000)
					band = 's1g';
				else
					continue;

				const offset = 'offset' in data[1][i] ? data[1][i].offset / 1000 : 0;
				const center_mhz = data[1][i].mhz + offset;
				this.channels[band].push(
					data[1][i].channel,
					this.formatChannel(data[1][i].channel, center_mhz),
					!data[1][i].restricted
				);

				if (L.toArray(data[1][i].flags).indexOf('indoor_only') > -1)
					(this.indoorChannels[band] ??= new Set()).add(String(data[1][i].channel));
			}

			var hwmodelist = L.toArray(data[0] ? data[0].getHWModes() : null)
				.reduce(function(o, v) { o[v] = true; return o }, {});

			this.modes = [
				'', 'Legacy', !hwmodelist.ah,
				'ah', 'AH', hwmodelist.ah,
				'n', 'N', hwmodelist.n,
				'ac', 'AC', hwmodelist.ac,
				'ax', 'AX', hwmodelist.ax,
				'be', 'BE', L.hasSystemFeature('hostapd', '11be') && hwmodelist.be
			];

			var htmodelist = L.toArray(data[0] ? data[0].getHTModes() : null)
				.reduce(function(o, v) { o[v] = true; return o }, {});

			this.htmodes = {
				'': [ '', '-', true ],
				'n': [
					'HT20', '20 MHz', htmodelist.HT20,
					'HT40', '40 MHz', htmodelist.HT40
				],
				'ac': [
					'VHT20', '20 MHz', htmodelist.VHT20,
					'VHT40', '40 MHz', htmodelist.VHT40,
					'VHT80', '80 MHz', htmodelist.VHT80,
					'VHT160', '160 MHz', htmodelist.VHT160
				],
				'ax': [
					'HE20', '20 MHz', htmodelist.HE20,
					'HE40', '40 MHz', htmodelist.HE40,
					'HE80', '80 MHz', htmodelist.HE80,
					'HE160', '160 MHz', htmodelist.HE160
				],
				'be': [
					'EHT20', '20 MHz', htmodelist.EHT20,
					'EHT40', '40 MHz', htmodelist.EHT40,
					'EHT80', '80 MHz', htmodelist.EHT80,
					'EHT160', '160 MHz', htmodelist.EHT160,
					'EHT320', '320 MHz', htmodelist.EHT320
				],
				// S1G doesn’t have HT modes, but we use this for the width. This is not used by the morse driver.
				'ah': [
					'0', '1 MHz', true,
					'1', '2 MHz', true,
					'2', '4 MHz', true,
					'3', '8 MHz', true,
					'4', '16 MHz', true,
				]
			};

			this.bands = {
				'': [
					'2g', '2.4 GHz', this.channels['2g'].length > 3,
					'5g', '5 GHz', this.channels['5g'].length > 3,
					'60g', '60 GHz', this.channels['60g'].length > 0,
					's1g', '< 1GHz', this.channels['s1g'].length > 0,
				],
				'n': [
					'2g', '2.4 GHz', this.channels['2g'].length > 3,
					'5g', '5 GHz', this.channels['5g'].length > 3
				],
				'ac': [
					'5g', '5 GHz', true
				],
				'ax': [
					'2g', '2.4 GHz', this.channels['2g'].length > 3,
					'5g', '5 GHz', this.channels['5g'].length > 3,
					'6g', '6 GHz', this.channels['6g'].length > 3
				],
				'be': [
					'2g', '2.4 GHz', this.channels['2g'].length > 3,
					'5g', '5 GHz', this.channels['5g'].length > 3,
					'6g', '6 GHz', this.channels['6g'].length > 3
				],
				'ah': [
					's1g', '< 1GHz', this.channels['s1g'].length > 0
				]
			};
		}, this));
	},

	setValues: function(sel, vals, displaySingleOption) {
		if (sel.vals)
			sel.vals.selected = sel.selectedIndex;

		while (sel.options[0])
			sel.remove(0);

		for (var i = 0; vals && i < vals.length; i += 3)
			if (vals[i+2])
				sel.add(E('option', { value: vals[i+0] }, [ vals[i+1] ]));

		if (vals && !isNaN(vals.selected))
			sel.selectedIndex = vals.selected;

		if (displaySingleOption) {
			sel.parentNode.style.display = (sel.options.length <= 0) ? 'none' : '';
		} else {
			sel.parentNode.style.display = (sel.options.length <= 1) ? 'none' : '';
		}
		sel.vals = vals;
	},

	// This is usually called from the onchange callback of a CBIWifiCountryValue
	// (there's no country element as part of this widget).
	toggleS1gCountry: function(section_id, country) {
		var elem = this.map.findElement('id', this.cbid(section_id));

		this.updateS1gCountry(elem, country);
		this.updateS1gChannelization(elem);
		this.toggleS1gChannelization(elem);
	},

	// The country and the channel can't be changed at the same time,
	// as the available channels depend on the country loaded into the driver.
	isCountryPending: function(section_id, country) {
		country ??= uci.get('wireless', section_id, 'country');

		return !!(this.activeCountry && country && this.activeCountry !== country);
	},

	updateCountryPending: function(section_id, country) {
		var elem = this.map.findElement('id', this.cbid(section_id));

		if (elem)
			this.setCountryPending(elem, this.isCountryPending(section_id, country));
	},

	// Disable every select in this widget and show a warning explaining why.
	setCountryPending: function(elem, pending) {
		var disabled = (this.disabled != null) ? this.disabled : this.map.readonly;

		for (const sel of elem.querySelectorAll('select'))
			sel.disabled = pending || !!disabled;

		var warning = elem.querySelector('.country-pending-warning');
		if (warning)
			warning.style.display = pending ? '' : 'none';
	},

	toggleS1gChannelization: function(elem) {
		this.updateS1gWidths(elem);
		this.toggleWifiS1gWidth(elem);
	},

	toggleWifiMode: function(elem) {
		this.updateWifiHTMode(elem);
		this.updateWifiBand(elem);
		this.updateWifiChannel(elem);
		this.checkWifiChannelRestriction(elem);

		this.map.checkDepends();
	},

	toggleWifiS1gWidth: function(elem) {
		this.updateWifiChannel(elem);
		this.toggleWifiS1gChannel(elem);
	},

	toggleWifiS1gChannel: function(elem) {
		this.checkWifiChannelRestriction(elem);
		this.updateS1gPrimChanWidths(elem);
		this.toggleWifiS1gPrimChanWidth(elem);
	},

	toggleWifiS1gPrimChanWidth: function(elem) {
		this.updateS1gPrim1mhzChanIndices(elem);

		this.map.checkDepends();
	},

	toggleWifiBand: function(elem) {
		this.updateWifiChannel(elem);
		this.checkWifiChannelRestriction(elem);

		this.map.checkDepends();
	},

	// Show a warning when the selected channel is indoor-only.
	checkWifiChannelRestriction: function(elem) {
		var band = elem.querySelector('.band');
		var chan = elem.querySelector('.channel');
		var restricted_chan = elem.querySelector('.restricted_channel');
		var indoor = this.indoorChannels ? this.indoorChannels[band.value] : null;

		if (restricted_chan)
			restricted_chan.style.display = (indoor && indoor.has(chan.value)) ? '' : 'none';
	},

	updateS1gCountry: function(elem, country) {
		elem.dataset.country = country;
	},

	updateS1gChannelization: function(elem, initialVal) {
		var s1gChznEl = elem.querySelector('.s1g-chzn');
		var s1gChznValues = [];

		for (const chzn of this.halowChannels.getChannelizations(this.s1gCountry(elem))) {
			s1gChznValues.push(chzn.codename, chzn.fullname, true);
		}

		this.setValues(s1gChznEl, s1gChznValues, false);

		if (initialVal) {
			s1gChznEl.value = initialVal;
		}
	},

	updateS1gWidths: function(elem) {
		var s1gWidthEl = elem.querySelector('.s1g-width');
		var s1gWidths = Array.from((new Set(
			Object.values(this.getCurrentHalowChannels(elem)).map(ch => ch.bw)
		)).keys());

		s1gWidths.sort((a, b) => Number(b) - Number(a));
		var s1gWidthsValues = [];
		for (const s1gWidth of s1gWidths) {
			s1gWidthsValues.push(s1gWidth, `${s1gWidth} MHz`, true);
		}

		this.setValues(s1gWidthEl, s1gWidthsValues, true);
	},

	updateS1gPrimChanWidths: function(elem, initialVal) {
		if (!this.primChanSelect) {
			return;
		}

		var s1gChanWidth = elem.querySelector('.s1g-prim-chan-width');
		var options = elem.querySelector('.s1g-width').value === '1' ? [
			'auto', 'auto', true,
			'1', '1 MHz', true,
		] : [
			'auto', 'auto', true,
			'2', '2 MHz', true,
			'1', '1 MHz', true,
		];

		this.setValues(s1gChanWidth, options, true);
		if (initialVal) {
			s1gChanWidth.value = initialVal;
		}
	},

	updateS1gPrim1mhzChanIndices: function(elem, initialVal) {
		if (!this.primChanSelect) {
			return;
		}

		var s1gChanWidth = elem.querySelector('.s1g-prim-chan-width');
		var s1gChanIndex = elem.querySelector('.s1g-prim-1mhz-chan-index');
		var channels = this.getCurrentHalowChannels(elem);
		var chanInfo = channels[elem.querySelector('.channel').value];

		var options = ['auto', 'auto', true];

		if (chanInfo && s1gChanWidth.value != 'auto') {
			for (const index of (chanInfo.prim_chan_indices_allowed[s1gChanWidth.value] ?? [])) {
				options.push(String(index), String(index), true);
			}
		}

		this.setValues(s1gChanIndex, options, true);
		if (initialVal) {
			s1gChanIndex.value = initialVal;
		}
	},

	updateWifiHTMode: function(elem) {
		var mode = elem.querySelector('.mode');
		var bwdt = elem.querySelector('.htmode');

		this.setValues(bwdt, this.htmodes[mode.value]);
	},

	updateWifiBand: function(elem) {
		var mode = elem.querySelector('.mode');
		var band = elem.querySelector('.band');

		this.setValues(band, this.bands[mode.value]);
	},

	updateWifiChannel: function(elem, existingChannel) {
		var bandEl = elem.querySelector('.band');
		var chanEl = elem.querySelector('.channel');

		var s1gWidth = elem.querySelector('.s1g-width')?.value;
		if (s1gWidth) {
			const hasAcs = L.hasSystemFeature('hostapd_s1g', 'acs') && !this.disableACS;
			const channelValues = hasAcs ? [ 'auto', 'auto', true ] : [];
			const chanList = [];
			const haLowChannels = this.getCurrentHalowChannels(elem);
			const chans = Object.values(haLowChannels).toSorted((a, b) => Number(a.centre_freq_mhz) - Number(b.centre_freq_mhz));
			for (const chanInfo of chans) {
				if (chanInfo.bw === s1gWidth) {
					channelValues.push(chanInfo.s1g_chan, this.formatChannel(chanInfo.s1g_chan, chanInfo.centre_freq_mhz), true);
					chanList.push(chanInfo.s1g_chan);
				}
			}

			this.setValues(chanEl, channelValues, true);

			if (haLowChannels[existingChannel]) {
				// i.e. after we've initially created the input widget, set the channel
				// to whatever is in UCI as long as that channel is in the channel map.
				chanEl.value = existingChannel;
			} else if (hasAcs && ['', 'auto', '0'].includes(existingChannel)) {
				chanEl.value = 'auto';
			} else if (chanList.length > 0) {
				// Prefer middle channel as the default over auto when selecting, because
				// auto causes many multi-iface options not to work.
				// Middle channel is better than side channels as it's less likely to
				// have back-offs (i.e. higher power).
				chanEl.value = chanList[Math.floor(chanList.length / 2)];
			}
		} else {
			this.setValues(chanEl, this.channels[bandEl.value]);
		}
	},

	setInitialValues: function(section_id, elem) {
		var mode = elem.querySelector('.mode'),
		    band = elem.querySelector('.band'),
		    chan = elem.querySelector('.channel'),
		    bwdt = elem.querySelector('.htmode'),
		    s1gchzn = elem.querySelector('.s1g-chzn'),
		    s1gWidth = elem.querySelector('.s1g-width'),
		    htval = uci.get('wireless', section_id, 'htmode'),
		    hwval = uci.get('wireless', section_id, 'hwmode'),
		    chval = uci.get('wireless', section_id, 'channel'),
		    s1gchanbwval = uci.get('wireless', section_id, 's1g_chanbw'),
			// s1g_oper_chwidth is only used by native s1g, not the morse driver
			s1goperchwidth = uci.get('wireless', section_id, 's1g_oper_chwidth'),
		    chznval = uci.get('wireless', section_id, 's1g_chzn'),
		    bandval = uci.get('wireless', section_id, 'band'),
		    country = uci.get('wireless', section_id, 'country'),
		    type = uci.get('wireless', section_id, 'type');

		if (type === 'morse') {
			if (!chznval) {
				chznval = this.halowChannels.getDefaultChannelization(country)?.codename;
			}

			const halowChannels = this.halowChannels.getMap(country, chznval);
			this.updateS1gCountry(elem, halowChannels ? country : DEFAULT_S1G_COUNTRY);
			this.updateS1gChannelization(elem, chznval);
			this.updateS1gWidths(elem);

			// If we have an existing channel, set the bw appropriately
			// and do _not_ trigger change events (it's a load!).
			const bw = halowChannels?.[chval]?.bw;
			if (bw) {
				s1gWidth.value = bw;
			} else if (s1gchanbwval) {
				s1gWidth.value = s1gchanbwval;
			}

			// This is only to convince 'write' that we're an s1g device.
			this.useBandOption = false;
			this.setValues(band, ['s1g', '< 1GHz', true]);
			band.value = 's1g';

			this.updateWifiChannel(elem, chval || 'auto');
			this.updateS1gPrimChanWidths(elem, uci.get('wireless', section_id, 's1g_prim_chwidth'))
			this.updateS1gPrim1mhzChanIndices(elem, uci.get('wireless', section_id, 's1g_prim_1mhz_chan_index'));
			this.map.checkDepends();

			return elem;
		}

		this.setValues(mode, this.modes);

		if (this.isNativeS1G(section_id))
			mode.value = 'ah';
		else if (/EHT20|EHT40|EHT80|EHT160|EHT320/.test(htval))
			mode.value = 'be';
		else if (/HE20|HE40|HE80|HE160/.test(htval))
			mode.value = 'ax';
		else if (/VHT20|VHT40|VHT80|VHT160/.test(htval))
			mode.value = 'ac';
		else if (/HT20|HT40/.test(htval))
			mode.value = 'n';
		else
			mode.value = '';

		this.toggleWifiMode(elem);

		if (hwval != null) {
			this.useBandOption = false;

			if (/ah/.test(hwval)) {
				band.value = 's1g';
			} else if (/a/.test(hwval))
				band.value = '5g';
			else
				band.value = '2g';
		}
		else {
			this.useBandOption = true;

			band.value = bandval;
		}

		this.toggleWifiBand(elem);
		bwdt.value = this.isNativeS1G(section_id) ? s1goperchwidth : htval;
		chan.value = chval || (chan.options[0] ? chan.options[0].value : 'auto');

		this.checkWifiChannelRestriction(elem);

		return elem;
	},

	renderWidget: function(section_id, option_index, cfgvalue) {
		// Confusingly, luci constructs the cbid without the overridden section_id
		// from this.ucisection. This is particularly odd since this.transformDepList
		// does do this transform. Seems like a bug to me, but for consistency
		// we retain this behaviour.
		var elem = E('div', {id: this.cbid(section_id)});

		dom.content(elem, [
			E('div', { 'class' : 'restricted_channel', 'style': 'display:none'}, [
				E('div', {'class': 'cbi-button alert-message warning disabled'}, _('Indoor Only Channel Selected'))
			]),
			E('label', { 'style': 'float:left; margin-right:3px; display:none;' }, [
				_('Mode'), E('br'),
				E('select', {
					'class': 'mode',
					'style': 'width:auto',
					'change': L.bind(this.toggleWifiMode, this, elem),
					'disabled': (this.disabled != null) ? this.disabled : this.map.readonly
				})
			]),
			E('label', { 'style': 'float:left; margin-right:3px; display:none;' }, [
				_('Band'), E('br'),
				E('select', {
					'class': 'band',
					'style': 'width:auto',
					'change': L.bind(this.toggleWifiBand, this, elem),
					'disabled': (this.disabled != null) ? this.disabled : this.map.readonly
				})
			]),
			E('label', { 'style': 'float:left; margin-right:3px; display:none;' }, [
				E('span', {
					'style': 'text-decoration: underline currentcolor dotted; cursor: help',
					'data-tooltip': _('Channelization standard; this will affect available channels and hence interoperability'),
				}, _('Channelization')),
				E('br'),
				E('select', {
					'class': 's1g-chzn',
					'style': 'width:auto',
					'change': L.bind(this.toggleS1gChannelization, this, elem),
					'disabled': (this.disabled != null) ? this.disabled : this.map.readonly
				})
			]),
			E('label', { 'style': 'float:left; margin-right:3px; display:none;' }, [
				_('Width'), E('br'),
				E('select', {
					'class': 's1g-width',
					'style': 'width:auto',
					'change': L.bind(this.toggleWifiS1gWidth, this, elem),
					'disabled': (this.disabled != null) ? this.disabled : this.map.readonly
				})
			]),
			E('label', { 'style': 'float:left; margin-right:3px; display:none;' }, [
				_('Channel'), E('br'),
				E('select', {
					'class': 'channel',
					'style': 'width:auto',
					'change': L.bind(this.toggleWifiS1gChannel, this, elem),
					'disabled': (this.disabled != null) ? this.disabled : this.map.readonly
				})
			]),
			E('label', { 'style': 'float:left; margin-right:3px; display:none;' }, [
				_('Width'), E('br'),
				E('select', {
					'class': 'htmode',
					'style': 'width:auto',
					'disabled': (this.disabled != null) ? this.disabled : this.map.readonly
				})
			]),
			// Sub-1 GHz primary 1MHz channel index
			// | <--------- 8MHz operating channel ----------> |
			// | -0- | -1- | -2- | -3- | -4- | -5- | -6- | -7- | 1 in 8 Primary Channel index
			// | ----4MHz operating--- |
			// | -0- | -1- | -2- | -3- |                         1 in 4 Primary Channel index
			// | -2MHz op- |
			// | -0- | -1- |                                     1 in 2 Primary Channel index
			// Only 1MHz and 2MHz supported.
			E('label', { 'style': 'float:left; margin-right:3px; display:none;', }, [
				E('span', {
					'style': 'text-decoration: underline currentcolor dotted; cursor: help',
					'data-tooltip': _('Primary Channel Width; available options will vary depending on the main channel'),
				}, _('Prim Width')),
				E('br'),
				E('select', {
					'class': 's1g-prim-chan-width',
					'style': 'width:auto',
					'change': L.bind(this.toggleWifiS1gPrimChanWidth, this, elem),
					'disabled': (this.disabled != null) ? this.disabled : this.map.readonly
				})
			]),
			E('label', { 'style': 'float:left; margin-right:3px; display:none;', }, [
				E('span', {
					'style': 'text-decoration: underline currentcolor dotted; cursor: help',
					'data-tooltip': _('Primary 1MHz Channel Index; available options will vary depending on the main channel'),
				}, _('Prim Index')),
				E('br'),
				E('select', {
					'class': 's1g-prim-1mhz-chan-index',
					'style': 'width:auto',
					'disabled': (this.disabled != null) ? this.disabled : this.map.readonly
				})
			]),
			E('br', { 'style': 'clear:left' }),
			E('div', {
				'class': 'cbi-value-description country-pending-warning',
				'style': 'display:none',
			}, _('Save and apply the new country before changing the operating frequency.'))
		]);

		const changeState = {};
		for (const el of elem.querySelectorAll('select')) {
			// Usually, this would be a widget-change event, but we're not backing
			// onto a normal UI element here, so...
			el.addEventListener('change',
				L.bind(this.map.checkDepends, this.map));

			el.addEventListener('change',
				L.bind(this.handleValueChange, this, section_id, changeState));
		}

		this.setInitialValues(this.ucisection || section_id, elem);

		// If the configured country hasn't been applied to the driver yet
		// (possibly from a previous page load), start off locked.
		this.setCountryPending(elem,
			this.isCountryPending(this.ucisection || section_id));

		return elem;
	},

	cfgvalue: function(section_id) {
		if (this.ucisection) {
			section_id = this.ucisection;
		}

		const morse = uci.get('wireless', section_id, 'type') === 'morse';
		const s1goperchwidth = uci.get('wireless', section_id, 's1g_oper_chwidth');
		const htval = uci.get('wireless', section_id, 'htmode');
		const country = uci.get('wireless', section_id, 'country');
		const channel = uci.get('wireless', section_id, 'channel');
		let chznval = uci.get('wireless', section_id, 's1g_chzn');
		let s1g_chanbw = uci.get('wireless', section_id, 's1g_chanbw');

		if (!chznval) {
			chznval = this.halowChannels.getDefaultChannelization(country)?.codename;
		}

		// We do this so that we can predict the initial bandwidth,
		// otherwise form.js will always consider that we've changed
		// (based on the formvalue) which will cause us to remove
		// s1g-prim-1mhz-chan-index and s1g-prim-chan-width unnecessarily.
		if (morse && country && channel && !s1g_chanbw) {
			s1g_chanbw = this.halowChannels.getMap(country, chznval)?.[channel]?.bw;
		}

		return [
		    this.isNativeS1G(section_id) ? s1goperchwidth : htval,
		    uci.get('wireless', section_id, 'band') || uci.get('wireless', section_id, 'hwmode'),
		    channel,
		    // If primChanSelect is _not_ set, any change to another value will clear the chan_index/chwidth.
		    // This is critical as the valid values for this vary between channels, and if the user can't
		    // see them at all they can easily end up in an invalid configuration by mistake.
		    this.primChanSelect ? uci.get('wireless', section_id, 's1g_prim_1mhz_chan_index') : undefined,
		    this.primChanSelect ? uci.get('wireless', section_id, 's1g_prim_chwidth') : undefined,
		    morse ? s1g_chanbw : undefined,
		    morse ? chznval : undefined,
		    // We put country here (and in formvalue) to make sure if the country has changed
		    // this counts for causing handleValueChange. Currently, this is only relevant
		    // for 'morse' devices.
		    morse ? country : undefined,
		];
	},

	formvalue: function(section_id) {
		var node = this.map.findElement('id', this.cbid(section_id));
		var removeAuto = function (val) {
			return val === 'auto' ? undefined : val;
		};

		return [
		    node.querySelector('.htmode').value || undefined,
		    node.querySelector('.band').value || undefined,
		    node.querySelector('.channel').value || undefined,
		    removeAuto(node.querySelector('.s1g-prim-1mhz-chan-index').value || undefined),
		    removeAuto(node.querySelector('.s1g-prim-chan-width').value || undefined),
		    node.querySelector('.s1g-width').value || undefined,
		    node.querySelector('.s1g-chzn').value || undefined,
		    node.dataset.country,
		];
	},

	s1gCountry: function (elem) {
		return elem.dataset.country;
	},

	write: function(section_id, value) {
		if (this.ucisection) {
			section_id = this.ucisection;
		}

		// For native s1g, htmode writes the width
		if (this.isNativeS1G(section_id)) {
			if (value[0] !== undefined) {
				uci.set('wireless', section_id, 's1g_oper_chwidth', value[0]);
			}
		}
		else
			uci.set('wireless', section_id, 'htmode', value[0]);

		if (this.useBandOption)
			uci.set('wireless', section_id, 'band', value[1]);
		else if (value[1] === 's1g')
			uci.set('wireless', section_id, 'hwmode', '11ah');
		else
			uci.set('wireless', section_id, 'hwmode', (value[1] == '2g') ? '11g' : '11a');

		uci.set('wireless', section_id, 'channel', value[2]);

		if (!this.isNativeS1G(section_id) && value[1] === 's1g') {
			uci.set('wireless', section_id, 's1g_prim_1mhz_chan_index', value[3]);
			uci.set('wireless', section_id, 's1g_prim_chwidth', value[4]);
		}

		uci.set('wireless', section_id, 's1g_chanbw', value[2] === 'auto' ? value[5] : undefined);
		uci.set('wireless', section_id, 's1g_chzn', value[6]);
	},

	formatChannel: function(chanNum, freqMHz) {
		const rounded = Math.round(freqMHz * 10) / 10;
		return (rounded % 1 !== 0)
			? '%d (%.1f MHz)'.format(chanNum, rounded)
			: '%d (%.0f MHz)'.format(chanNum, rounded);
	},
});


var CBIWifiTxPowerValue = form.ListValue.extend({
	callTxPowerList: rpc.declare({
		object: 'iwinfo',
		method: 'txpowerlist',
		params: [ 'device' ],
		expect: { results: [] }
	}),

	load: function(section_id) {
		return this.callTxPowerList(section_id).then(L.bind(function(pwrlist) {
			this.powerval = this.wifiNetwork ? this.wifiNetwork.getTXPower() : null;
			this.poweroff = this.wifiNetwork ? this.wifiNetwork.getTXPowerOffset() : null;

			this.value('', _('driver default'));

			for (var i = 0; i < pwrlist.length; i++)
				this.value(pwrlist[i].dbm, '%d dBm (%d mW)'.format(pwrlist[i].dbm, pwrlist[i].mw));

			return form.ListValue.prototype.load.apply(this, [section_id]);
		}, this));
	},

	renderWidget: function(section_id, option_index, cfgvalue) {
		var widget = form.ListValue.prototype.renderWidget.apply(this, [section_id, option_index, cfgvalue]);
		    widget.firstElementChild.style.width = 'auto';

		dom.append(widget, E('span', [
			' - ', _('Current power'), ': ',
			E('span', [ this.powerval != null ? '%d dBm'.format(this.powerval) : E('em', _('unknown')) ]),
			this.poweroff ? ' + %d dB offset = %s dBm'.format(this.poweroff, this.powerval != null ? this.powerval + this.poweroff : '?') : ''
		]));

		return widget;
	}
});

var CBIWifiCountryValue = form.Value.extend({
	__init__: function() {
		this.super('__init__', arguments);
		this.default = DEFAULT_S1G_COUNTRY;
	},

	callCountryList: rpc.declare({
		object: 'iwinfo',
		method: 'countrylist',
		params: [ 'device' ],
		expect: { results: [] }
	}),

	load: function(section_id) {
		const s1g = uci.get('wireless', section_id, 'band') == 's1g' || uci.get('wireless', section_id, 'hwmode') == '11ah';
		if (L.hasSystemFeature('morseregionlock')) {
			this.readonly = true;
			this.description = _("This device is locked to this country.");
			return form.Value.prototype.load.apply(this, [section_id]);
		}

		if (s1g) {
			return halow.loadChannels().then(channels => {
				const csvCountries = channels.getCountryCodes();

				return this.callCountryList(section_id).then(countryList => {
					delete this.keylist;
					delete this.vallist;

					const validCodes = new Set();
					for (const country of L.toArray(countryList)) {
						if (csvCountries.has(country.iso3166)) {
							validCodes.add(country.iso3166);
							this.value(country.iso3166, '%s - %s'.format(country.iso3166, country.country));
						}
					}

					return form.Value.prototype.load.apply(this, [section_id])
				});
			});
		} else {
			return this.callCountryList(section_id).then(L.bind(function(countrylist) {
				delete this.keylist;
				delete this.vallist;

				if (Array.isArray(countrylist) && countrylist.length > 0) {
					this.value('', _('driver default'));

					for (var i = 0; i < countrylist.length; i++) {
						this.value(countrylist[i].iso3166, '%s - %s'.format(countrylist[i].iso3166, countrylist[i].country));
					}
				}

				return form.Value.prototype.load.apply(this, [section_id]);
			}, this));
		}
	},

	validate: function(section_id, formvalue) {
		if (formvalue != null && formvalue != '' && !/^[A-Z0-9][A-Z0-9]$/.test(formvalue))
			return _('Use ISO/IEC 3166 alpha2 country codes.');

		return true;
	},

	renderWidget: function(section_id, option_index, cfgvalue) {
		var typeClass = (this.keylist && this.keylist.length) ? form.ListValue : form.Value;
		return typeClass.prototype.renderWidget.apply(this, [section_id, option_index, cfgvalue]);
	}
});

var CBIZoneSelect = form.ListValue.extend({
	__name__: 'CBI.ZoneSelect',

	load(section_id) {
		return Promise.all([ firewall.getZones(), network.getNetworks() ]).then(L.bind(function(zn) {
			this.zones = zn[0];
			this.networks = zn[1];

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},

	lookupZone(name) {
		return this.zones.filter(function(zone) { return zone.getName() == name })[0];
	},

	lookupNetwork(name) {
		return this.networks.filter(function(network) { return network.getName() == name })[0];
	},

	renderWidget(section_id, option_index, cfgvalue) {
		const values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		let isOutputOnly = false;
		const choices = {};
		let datatype_str = 'ucifw4zonename';
		if (!L.hasSystemFeature('firewall4'))
			datatype_str = `and(${datatype_str},maxlength(11))`;
		if (this.allowany && this.nocreate)
			datatype_str = `or(${datatype_str},"*")`;
		if (this.multiple)
			datatype_str = `list(${datatype_str})`;

		if (this.option == 'dest') {
			for (let c of this.section.children) {
				const opt = c;
				if (opt.option == 'src') {
					const val = opt.cfgvalue(section_id) || opt.default;
					isOutputOnly = (val == null || val == '');
					break;
				}
			}

			this.title = isOutputOnly ? _('Output zone') :  _('Destination zone');
		}

		if (this.allowlocal) {
			choices[''] = E('span', {
				'class': 'zonebadge',
				'style': firewall.getZoneColorStyle(null)
			}, [
				E('strong', _('Device')),
				(this.allowany || this.allowlocal)
					? E('span', ' (%s)'.format(this.option != 'dest' ? _('output') : _('input'))) : ''
			]);
		}
		else if (!this.multiple && (this.rmempty || this.optional)) {
			choices[''] = E('span', {
				'class': 'zonebadge',
				'style': firewall.getZoneColorStyle(null)
			}, E('em', _('unspecified')));
		}

		if (this.allowany) {
			choices['*'] = E('span', {
				'class': 'zonebadge',
				'style': firewall.getZoneColorStyle(null)
			}, [
				E('strong', _('Any zone')),
				(this.allowany && this.allowlocal && !isOutputOnly) ? E('span', ' (%s)'.format(_('forward'))) : ''
			]);
		}

		for (let zone of this.zones) {
			const name = zone.getName();
			const networks = zone.getNetworks();
			const ifaces = [];

			if (!this.filter(section_id, name))
				continue;

			for (let n of networks) {
				const network = this.lookupNetwork(n);

				if (!network)
					continue;

				const span = E('span', {
					'class': 'ifacebadge' + (network.isUp() ? ' ifacebadge-active' : '')
				}, network.getName() + ': ');

				const devices = getDevices(network);

				for (let d of devices) {
					span.appendChild(E('img', {
						'title': d.getI18n(),
						'src': L.resource('icons/%s%s.svg'.format(d.getType(), d.isUp() ? '' : '_disabled'))
					}));
				}

				if (!devices.length)
					span.appendChild(E('em', _('(empty)')));

				ifaces.push(span);
			}

			if (!ifaces.length)
				ifaces.push(E('em', _('(empty)')));

			choices[name] = E('span', {
				'class': 'zonebadge',
				'style': firewall.getZoneColorStyle(zone)
			}, [ E('strong', name) ].concat(ifaces));
		}

		const widget = new ui.Dropdown(values, choices, {
			id: this.cbid(section_id),
			sort: true,
			multiple: this.multiple,
			optional: this.optional || this.rmempty,
			disabled: (this.readonly != null) ? this.readonly : this.map.readonly,
			select_placeholder: E('em', _('unspecified')),
			display_items: this.display_size || this.size || 3,
			dropdown_items: this.dropdown_size || this.size || 5,
			validate: L.bind(this.validate, this, section_id),
			datatype: datatype_str,
			create: !this.nocreate,
			create_markup: '' +
				'<li data-value="{{value}}">' +
					'<span class="zonebadge" style="background:repeating-linear-gradient(45deg,rgba(204,204,204,0.5),rgba(204,204,204,0.5) 5px,rgba(255,255,255,0.5) 5px,rgba(255,255,255,0.5) 10px)">' +
						'<strong>{{value}}:</strong> <em>('+_('create')+')</em>' +
					'</span>' +
				'</li>'
		});

		const elem = widget.render();

		if (this.option == 'src') {
			elem.addEventListener('cbi-dropdown-change', L.bind(function(ev) {
				const opt = this.map.lookupOption('dest', section_id);
				const val = ev.detail.instance.getValue();

				if (opt == null)
					return;

				const cbid = opt[0].cbid(section_id);
				const label = document.querySelector('label[for="widget.%s"]'.format(cbid));
				const node = document.getElementById(cbid);

				L.dom.content(label, val == '' ? _('Output zone') : _('Destination zone'));

				if (val == '') {
					if (L.dom.callClassMethod(node, 'getValue') == '')
						L.dom.callClassMethod(node, 'setValue', '*');

					const emptyval = node.querySelector('[data-value=""]');
					const anyval = node.querySelector('[data-value="*"]');

					L.dom.content(anyval.querySelector('span'), E('strong', _('Any zone')));

					if (emptyval != null)
						emptyval.parentNode.removeChild(emptyval);
				}
				else {
					const anyval = node.querySelector('[data-value="*"]') || '';
					let emptyval = node.querySelector('[data-value=""]') || '';

					if (emptyval == null && anyval) {
						emptyval = anyval.cloneNode(true);
						emptyval.removeAttribute('display');
						emptyval.removeAttribute('selected');
						emptyval.setAttribute('data-value', '');
					}

					if (opt[0]?.allowlocal && emptyval)
						L.dom.content(emptyval.querySelector('span'), [
							E('strong', _('Device')), E('span', ' (%s)'.format(_('input')))
						]);
					if (opt[0]?.allowany && anyval && emptyval) {
						L.dom.content(anyval.querySelector('span'), [
							E('strong', _('Any zone')), E('span', ' (%s)'.format(_('forward')))
						]);

						anyval.parentNode.insertBefore(emptyval, anyval);
					}
				}

			}, this));
		}
		else if (isOutputOnly) {
			const emptyval = elem.querySelector('[data-value=""]');
			emptyval.parentNode.removeChild(emptyval);
		}

		return elem;
	},
});

var CBIZoneForwards = form.DummyValue.extend({
	__name__: 'CBI.ZoneForwards',

	load(section_id) {
		return Promise.all([
			firewall.getDefaults(),
			firewall.getZones(),
			network.getNetworks(),
			network.getDevices()
		]).then(L.bind(function(dznd) {
			this.defaults = dznd[0];
			this.zones = dznd[1];
			this.networks = dznd[2];
			this.devices = dznd[3];

			return this.super('load', section_id);
		}, this));
	},

	renderZone(zone) {
		const name = zone.getName();
		const networks = zone.getNetworks();
		const devices = zone.getDevices();
		const subnets = zone.getSubnets();
		const ifaces = [];

		for (let n of networks) {
			const network = this.networks.filter(function(net) { return net.getName() == n })[0];

			if (!network)
				continue;

			const span = E('span', {
				'class': 'ifacebadge' + (network.isUp() ? ' ifacebadge-active' : '')
			}, network.getName() + ': ');

			const subdevs = getDevices(network);

			for (let s of subdevs) {
				span.appendChild(E('img', {
					'title': s.getI18n(),
					'src': L.resource('icons/%s%s.svg'.format(s.getType(), s.isUp() ? '' : '_disabled'))
				}));
			}

			if (!subdevs.length)
				span.appendChild(E('em', _('(empty)')));

			ifaces.push(span);
		}

		for (let d of devices) {
			const device = this.devices.filter(function(dev) { return dev.getName() == d })[0];
			const title = device ? device.getI18n() : _('Absent Interface');
			const type = device ? device.getType() : 'ethernet';
			const up = device ? device.isUp() : false;

			ifaces.push(E('span', { 'class': 'ifacebadge' }, [
				E('img', {
					'title': title,
					'src': L.resource('icons/%s%s.svg'.format(type, up ? '' : '_disabled'))
				}),
				device ? device.getName() : d
			]));
		}

		if (subnets.length > 0)
			ifaces.push(E('span', { 'class': 'ifacebadge' }, [ '{ %s }'.format(subnets.join('; ')) ]));

		if (!ifaces.length)
			ifaces.push(E('span', { 'class': 'ifacebadge' }, E('em', _('(empty)'))));

		return E('label', {
			'class': 'zonebadge cbi-tooltip-container',
			'style': firewall.getZoneColorStyle(zone)
		}, [
			E('strong', name),
			E('div', { 'class': 'cbi-tooltip' }, ifaces)
		]);
	},

	renderWidget(section_id, option_index, cfgvalue) {
		const value = (cfgvalue != null) ? cfgvalue : this.default;
		const zone = this.zones.filter(function(z) { return z.getName() == value })[0];

		if (!zone)
			return E([]);

		const forwards = zone.getForwardingsBy('src');
		const dzones = [];

		for (var i = 0; i < forwards.length; i++) {
			const dzone = forwards[i].getDestinationZone();

			if (!dzone)
				continue;

			dzones.push(this.renderZone(dzone));
		}

		if (!dzones.length)
			dzones.push(E('label', { 'class': 'zonebadge zonebadge-empty' },
				E('strong', this.defaults.getForward())));
		else
			dzones.push(E('label', { 'class': 'zonebadge zonebadge-empty' },
				E('strong', '%s %s'.format(this.defaults.getForward(), ('all others')))));

		return E('div', { 'class': 'zone-forwards' }, [
			E('div', { 'class': 'zone-src' }, this.renderZone(zone)),
			E('span', '⇒'),
			E('div', { 'class': 'zone-dest' }, dzones)
		]);
	},
});

const CBIIPSelect = form.ListValue.extend({
	__name__: 'CBI.IPSelect',

	load(section_id) {
		return network.getDevices().then(L.bind(function(devices) {
			this.devices = devices;
			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},

	renderIfaceBadge(device, ip) {
		return E('div', {}, [
			ip,
			' ',
			E('span', { 'class': 'ifacebadge', }, [ device.getName(),
				E('img', {
					'title': device.getI18n(),
					'src': L.resource('icons/%s%s.svg'.format(device.getType(), device.isUp() ? '' : '_disabled'))
				})
			]),
		]);
	},

	renderWidget(section_id, option_index, cfgvalue) {
		let values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		const choices = {};
		const checked = {};

		for (const val of values)
			checked[val] = true;

		values = [];

		if (!this.multiple && (this.rmempty || this.optional))
			choices[''] = E('em', _('unspecified'));


		for (const device of (this.devices || [])) {
			const name = device.getName();

			if (name == this.exclude || !this.filter(section_id, name))
				continue;

			if (name == 'loopback' && !this.loopback)
				continue;

			if (this.novirtual && device.isVirtual())
				continue;

			for (const ip of [...device.getIPAddrs(), ...device.getIP6Addrs()]) {
				const iponly = ip.split('/')?.[0]
				if (checked[iponly])
					values.push(iponly);
				choices[iponly] = this.renderIfaceBadge(device, iponly);
			}
		}

		const widget = new ui.Dropdown(this.multiple ? values : values[0], choices, {
			id: this.cbid(section_id),
			sort: true,
			multiple: this.multiple,
			optional: this.optional || this.rmempty,
			disabled: (this.readonly != null) ? this.readonly : this.map.readonly,
			select_placeholder: E('em', _('unspecified')),
			display_items: this.display_size || this.size || 2,
			dropdown_items: this.dropdown_size || this.size || 5,
			datatype: this.multiple ? 'list(ipaddr)' : 'ipaddr',
			validate: L.bind(this.validate, this, section_id),
			create: false,
		});

		return widget.render();
	},

	textvalue(section_id) {
		const cfgvalue = this.cfgvalue(section_id);
		const values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		const rv = E([]);

		for (const device of (this.devices || [])) {
			for (const ip of [...device.getIPAddrs(), ...device.getIP6Addrs()]) {
				const iponly = ip.split('/')[0];
				if (values.indexOf(iponly) === -1)
					continue;

				if (rv.childNodes.length)
					rv.appendChild(document.createTextNode(' '));

				rv.appendChild(this.renderIfaceBadge(device, iponly));
			}
		}

		if (!rv.firstChild)
			rv.appendChild(E('em', _('unspecified')));

		return rv;
	},
});


var CBINetworkSelect = form.ListValue.extend({
	__name__: 'CBI.NetworkSelect',

	load(section_id) {
		return network.getNetworks().then(L.bind(function(networks) {
			this.networks = networks;

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},

	renderIfaceBadge(network) {
		const span = E('span', { 'class': 'ifacebadge' }, network.getName() + ': ');
		const devices = getDevices(network);

		for (let d of devices) {
			span.appendChild(E('img', {
				'title': d.getI18n(),
				'src': L.resource('icons/%s%s.svg'.format(d.getType(), d.isUp() ? '' : '_disabled'))
			}));
		}

		if (!devices.length) {
			span.appendChild(E('em', { 'class': 'hide-close' }, _('(no interfaces attached)')));
			span.appendChild(E('em', { 'class': 'hide-open' }, '-'));
		}

		return span;
	},

	renderWidget(section_id, option_index, cfgvalue) {
		let values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		const choices = {};
		const checked = {};

		for (var i = 0; i < values.length; i++)
			checked[values[i]] = true;

		values = [];

		if (!this.multiple && (this.rmempty || this.optional))
			choices[''] = E('em', _('unspecified'));

		for (let network of this.networks) {
			const name = network.getName();

			if (name == this.exclude || !this.filter(section_id, name))
				continue;

			if (name == 'loopback' && !this.loopback)
				continue;

			if (this.novirtual && network.isVirtual())
				continue;

			if (checked[name])
				values.push(name);

			choices[name] = this.renderIfaceBadge(network);
		}

		const widget = new ui.Dropdown(this.multiple ? values : values[0], choices, {
			id: this.cbid(section_id),
			sort: true,
			multiple: this.multiple,
			optional: this.optional || this.rmempty,
			disabled: (this.readonly != null) ? this.readonly : this.map.readonly,
			select_placeholder: E('em', _('unspecified')),
			display_items: this.display_size || this.size || 3,
			dropdown_items: this.dropdown_size || this.size || 5,
			datatype: this.multiple ? 'list(uciname)' : 'uciname',
			validate: L.bind(this.validate, this, section_id),
			create: !this.nocreate,
			create_markup: '' +
				'<li data-value="{{value}}">' +
					'<span class="ifacebadge" style="background:repeating-linear-gradient(45deg,rgba(204,204,204,0.5),rgba(204,204,204,0.5) 5px,rgba(255,255,255,0.5) 5px,rgba(255,255,255,0.5) 10px)">' +
						'{{value}}: <em>('+_('create')+')</em>' +
					'</span>' +
				'</li>'
		});

		return widget.render();
	},

	textvalue(section_id) {
		const cfgvalue = this.cfgvalue(section_id);
		const values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		const rv = E([]);

		for (let network of this.networks) {
			const name = network.getName();

			if (values.indexOf(name) == -1)
				continue;

			if (rv.length)
				L.dom.append(rv, ' ');

			L.dom.append(rv, this.renderIfaceBadge(network));
		}

		if (!rv.firstChild)
			rv.appendChild(E('em', _('unspecified')));

		return rv;
	},
});

var CBIDeviceSelect = form.ListValue.extend({
	__name__: 'CBI.DeviceSelect',

	load(section_id) {
		return Promise.all([
			network.getDevices(),
			this.noaliases ? null : network.getNetworks()
		]).then(L.bind(function(data) {
			this.devices = data[0];
			this.networks = data[1];

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},

	renderWidget(section_id, option_index, cfgvalue) {
		var values = L.toArray((cfgvalue != null) ? cfgvalue : this.default),
		    choices = {},
		    checked = {},
		    order = [];

		for (var i = 0; i < values.length; i++)
			checked[values[i]] = true;

		values = [];

		if (!this.multiple && (this.rmempty || this.optional))
			choices[''] = E('em', _('unspecified'));

		for (let device of this.devices) {
			const name = device.getName();
			const type = device.getType();

			if (name == 'lo' || name == this.exclude || !this.filter(section_id, name))
				continue;

			if (this.noaliases && type == 'alias')
				continue;

			if (this.nobridges && type == 'bridge')
				continue;

			if (this.noinactive && device.isUp() == false)
				continue;

			const item = E([
				E('img', {
					'title': device.getI18n(),
					'src': L.resource('icons/%s%s.svg'.format(type, device.isUp() ? '' : '_disabled'))
				}),
				E('span', { 'class': 'hide-open' }, [ name ]),
				E('span', { 'class': 'hide-close'}, [ device.getI18n() ])
			]);

			const networks = device.getNetworks();

			if (networks.length > 0)
				L.dom.append(item.lastChild, [ ' (', networks.map(function(n) { return n.getName() }).join(', '), ')' ]);

			if (checked[name])
				values.push(name);

			choices[name] = item;
			order.push(name);
		}

		if (this.networks != null) {
			for (let net of this.networks) {
				const device = network.instantiateDevice('@%s'.format(net.getName()), net);
				const name = device.getName();

				if (name == '@loopback' || name == this.exclude || !this.filter(section_id, name))
					continue;

				if (this.noinactive && net.isUp() == false)
					continue;

				const item = E([
					E('img', {
						'title': device.getI18n(),
						'src': L.resource('icons/alias%s.svg'.format(device.isUp() ? '' : '_disabled'))
					}),
					E('span', { 'class': 'hide-open' }, [ name ]),
					E('span', { 'class': 'hide-close'}, [ device.getI18n() ])
				]);

				if (checked[name])
					values.push(name);

				choices[name] = item;
				order.push(name);
			}
		}

		if (this.includeips) {
			this.devices.forEach(net_dev => {
				['getIPAddrs', 'getIP6Addrs'].forEach(fn => {
					net_dev[fn]().forEach(addr => {
						const name = addr.split('/')[0];
						if (checked[name]) values.push(name);

						choices[name] = E([], [name, ' (', E('strong', net_dev.getName()), ')']);
						order.push(name);
					});
				});
			});
		}

		if (!this.nocreate) {
			const keys = Object.keys(checked).sort(L.naturalCompare);

			for (let k of keys) {
				if (choices.hasOwnProperty(k))
					continue;

				choices[k] = E([
					E('img', {
						'title': _('Absent Interface'),
						'src': L.resource('icons/ethernet_disabled.svg')
					}),
					E('span', { 'class': 'hide-open' }, [ k ]),
					E('span', { 'class': 'hide-close'}, [ '%s: "%h"'.format(_('Absent Interface'), k) ])
				]);

				values.push(k);
				order.push(k);
			}
		}

		const widget = new ui.Dropdown(this.multiple ? values : values[0], choices, {
			id: this.cbid(section_id),
			sort: order,
			multiple: this.multiple,
			optional: this.optional || this.rmempty,
			disabled: (this.readonly != null) ? this.readonly : this.map.readonly,
			select_placeholder: E('em', _('unspecified')),
			display_items: this.display_size || this.size || 3,
			dropdown_items: this.dropdown_size || this.size || 5,
			validate: L.bind(this.validate, this, section_id),
			create: !this.nocreate,
			create_markup: '' +
				'<li data-value="{{value}}">' +
					'<img title="'+_('Custom Interface')+': &quot;{{value}}&quot;" src="'+L.resource('icons/ethernet_disabled.svg')+'" />' +
					'<span class="hide-open">{{value}}</span>' +
					'<span class="hide-close">'+_('Custom Interface')+': "{{value}}"</span>' +
				'</li>'
		});

		return widget.render();
	},
});

var CBIUserSelect = form.ListValue.extend({
	__name__: 'CBI.UserSelect',

	load(section_id) {
		return getUsers().then(L.bind(function(users) {
			delete this.keylist;
			delete this.vallist;
			for (var i = 0; i < users.length; i++) {
				this.value(users[i]);
			}

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},
});

var CBIGroupSelect = form.ListValue.extend({
	__name__: 'CBI.GroupSelect',

	load(section_id) {
		return getGroups().then(L.bind(function(groups) {
			for (var i = 0; i < groups.length; i++) {
				this.value(groups[i]);
			}

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},
});


return L.Class.extend({
	ZoneSelect: CBIZoneSelect,
	ZoneForwards: CBIZoneForwards,
	IPSelect: CBIIPSelect,
	NetworkSelect: CBINetworkSelect,
	DeviceSelect: CBIDeviceSelect,
	UserSelect: CBIUserSelect,
	GroupSelect: CBIGroupSelect,
	WifiFrequencyValue: CBIWifiFrequencyValue,
	WifiTxPowerValue: CBIWifiTxPowerValue,
	WifiCountryValue: CBIWifiCountryValue,
});
