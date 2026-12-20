'use strict';
'require form';
'require network';
'require validation';

/**
 * Determine whether a provided value is a CIDR format IP string.
 * @param {string} value the IP string to test.
 * @returns {boolean}
 */
function isCIDR(value) {
	return Array.isArray(value) || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\/(\d{1,2}|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.test(value);
}

/**
 * Collect a section's IPv4 subnet details: its addresses, netmask, configured
 * and default broadcast address, and network identifier.
 * @param {Node} s the form section.
 * @param {string} section_id
 * @returns {object} the details, or an empty object if no subnet can be formed.
 */
function getIPv4SubnetInfo(s, section_id) {
	// Fall back to cfgvalue if formvalue not available in case
	const ipaddr = s.formvalue(section_id, 'ipaddr') ?? s.cfgvalue(section_id, 'ipaddr');
	const ipaddrs = ipaddr ? L.toArray(ipaddr) : [];
	const netmask = s.formvalue(section_id, 'netmask') ?? s.cfgvalue(section_id, 'netmask');
	const broadcast = s.formvalue(section_id, 'broadcast') ?? s.cfgvalue(section_id, 'broadcast');
	let firstsubnet = null;

	/* only form a subnet if both parts exist */
	if (ipaddrs.length && ipaddrs[0] && netmask)
		firstsubnet = ipaddrs[0] + '/' + netmask;
	else if (ipaddrs.length)
		firstsubnet = ipaddrs.find(a => a.includes('/'));

	if (!firstsubnet)
		return {};

	const [addr_str, mask_str] = firstsubnet.split('/');
	const addr = validation.parseIPv4(addr_str);
	if (!addr)
		return {};

	let mask = mask_str;

	if (!isNaN(mask))
		mask = validation.parseIPv4(network.prefixToMask(+mask));
	else
		mask = validation.parseIPv4(mask);

	if (!mask)
		return {};

	const broadcast_default = [
		addr[0] | (~mask[0] >>> 0 & 255),
		addr[1] | (~mask[1] >>> 0 & 255),
		addr[2] | (~mask[2] >>> 0 & 255),
		addr[3] | (~mask[3] >>> 0 & 255)
	].join('.');

	var networkid = [
		addr[0] & mask[0],
		addr[1] & mask[1],
		addr[2] & mask[2],
		addr[3] & mask[3]
	].join('.');

	return {
		ipaddrs: ipaddrs.map(a => a.split('/')[0]),
		netmask: mask.join('.'),
		broadcast, broadcast_default, networkid
	};
}

/**
 * Validate a section's IPv4 address, netmask and broadcast values: update the
 * broadcast placeholder, refuse a broadcast address on a /31 or /32 subnet,
 * and refuse an address equal to the broadcast address or the network
 * identifier.
 * @param {string} section_id
 * @param {string} value
 * @returns {boolean|string}
 */
function validateIPv4SubnetInfo(section_id, value) {
	const opt = this.map.lookupOption('broadcast', section_id);
	const node = opt ? this.map.findElement('id', opt[0].cbid(section_id)) : null;
	const {ipaddrs, netmask, broadcast, broadcast_default, networkid} = getIPv4SubnetInfo(this.section, section_id);

	if (['255.255.255.254', '255.255.255.255'].includes(netmask)) {
		if (node != null)
			node.querySelector('input').removeAttribute('placeholder');

		if (broadcast != null)
			return _('Should not define broadcast address for /31 or /32 subnet');
		else
			return true;
	}

	var bc_input = node?.querySelector('input');
	if (bc_input != null) {
		if (broadcast_default != null)
			bc_input.setAttribute('placeholder', broadcast_default);
		else
			bc_input.removeAttribute('placeholder');
	}

	if (ipaddrs != null) {
		if (ipaddrs.includes(broadcast && broadcast !== '' ? broadcast : broadcast_default))
			return _('IP shouldn\'t be the same as broadcast address');
		if (ipaddrs.includes(networkid))
			return _('IP shouldn\'t be the same as network identifier (first address in subnet)');
	}

	return true;
}

return network.registerProtocol('static', {
	CBIIPValue: form.Value.extend({
		handleSwitch(section_id, option_index, ev) {
			const maskopt = this.map.lookupOption('netmask', section_id);

			if (maskopt == null || !this.isValid(section_id))
				return;

			const maskval = maskopt[0].formvalue(section_id);
			const addrval = this.formvalue(section_id);
			const prefix = maskval ? network.maskToPrefix(maskval) : 32;

			if (prefix == null)
				return;

			this.datatype = 'or(cidr4,ipmask4)';

			let parent = L.dom.parent(ev.target, '.cbi-value-field');
			L.dom.content(parent, form.DynamicList.prototype.renderWidget.apply(this, [
				section_id,
				option_index,
				addrval ? '%s/%d'.format(addrval, prefix) : ''
			]));

			const masknode = this.map.findElement('id', maskopt[0].cbid(section_id));
			if (masknode) {
				parent = L.dom.parent(masknode, '.cbi-value');
				parent.parentNode.removeChild(parent);
			}
		},

		renderWidget(section_id, option_index, cfgvalue) {
			const widget = isCIDR(cfgvalue) ? 'DynamicList' : 'Value';

			if (widget == 'DynamicList') {
				this.datatype = 'or(cidr4,ipmask4)';
				this.placeholder = _('Add IPv4 address…');
			}
			else {
				this.datatype = 'ip4addr("nomask")';
			}

			const node = form[widget].prototype.renderWidget.apply(this, [ section_id, option_index, cfgvalue ]);

			if (widget == 'Value')
				L.dom.append(node, E('button', {
					'class': 'cbi-button cbi-button-neutral',
					'title': _('Switch to CIDR list notation'),
					'aria-label': _('Switch to CIDR list notation'),
					'click': L.bind(this.handleSwitch, this, section_id, option_index)
				}, '…'));

			return node;
		},

		validate: validateIPv4SubnetInfo
	}),

	CBINetmaskValue: form.Value.extend({
		render(option_index, section_id, in_table) {
			var addropt = this.section.children.filter(function(o) { return o.option == 'ipaddr' })[0],
			    addrval = addropt ? addropt.cfgvalue(section_id) : null;

			if (addrval != null && isCIDR(addrval))
				return E([]);

			this.value('255.255.255.0');
			this.value('255.255.0.0');
			this.value('255.0.0.0');

			return form.Value.prototype.render.apply(this, [ option_index, section_id, in_table ]);
		},

		datatype: 'ip4addr("true")',
		validate: validateIPv4SubnetInfo
	}),

	CBIGatewayValue: form.Value.extend({
		datatype: 'ip4addr("nomask")',

		render(option_index, section_id, in_table) {
			return network.getWANNetworks().then(L.bind(function(wans) {
				if (wans.length == 1) {
					var gwaddr = wans[0].getGatewayAddr();
					this.placeholder = gwaddr ? '%s (%s)'.format(gwaddr, wans[0].getName()) : '';
				}

				return form.Value.prototype.render.apply(this, [ option_index, section_id, in_table ]);
			}, this));
		},

		validate(section_id, value) {
			const addropt = this.section.children.filter(function(o) { return o.option == 'ipaddr' })[0];
			const addrval = addropt ? L.toArray(addropt.cfgvalue(section_id)) : null;

			if (addrval != null) {
				for (let a of addrval) {
					const addr = a.split('/')[0];
					if (value == addr)
						return _('The gateway address must not be a local IP address');
				}
			}

			return true;
		}
	}),

	CBIBroadcastValue: form.Value.extend({
		datatype: 'ip4addr("nomask")',

		render(option_index, section_id, in_table) {
			const {broadcast_default} = getIPv4SubnetInfo(this.section, section_id);
			this.placeholder = broadcast_default;
			return form.Value.prototype.render.apply(this, [ option_index, section_id, in_table ]);
		},

		validate: validateIPv4SubnetInfo
	}),

	getI18n() {
		return _('Static address');
	},

	renderFormOptions(s) {
		let o;

		s.taboption('general', this.CBIIPValue, 'ipaddr', _('IPv4 address'));
		s.taboption('general', this.CBINetmaskValue, 'netmask', _('IPv4 netmask'));
		s.taboption('general', this.CBIGatewayValue, 'gateway', _('IPv4 gateway'));
		s.taboption('general', this.CBIBroadcastValue, 'broadcast', _('IPv4 broadcast'));

		o = s.taboption('general', form.DynamicList, 'ip6addr', _('IPv6 address'));
		o.datatype = 'ip6addr';
		o.placeholder = _('Add IPv6 address…');

		o = s.taboption('general', form.Value, 'ip6gw', _('IPv6 gateway'));
		o.datatype = 'ip6addr("nomask")';

		o = s.taboption('general', form.Value, 'ip6prefix', _('IPv6 routed prefix'), _('Public prefix routed to this device for distribution to clients.'));
		o.datatype = 'ip6addr';
	}
});
