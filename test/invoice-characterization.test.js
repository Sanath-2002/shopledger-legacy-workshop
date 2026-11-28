const assert = require('node:assert/strict');
const test = require('node:test');
const coupons = require('../lib/coupons');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billedOrder(items, coupon = '') {
  const db = { orders: [], nextOrderId: 1001 };
  const { subtotal, discount, tax, total } = pricing.computeTotals(items, coupon);
  return orders.add(db, {
    date: '15/03/2022',
    customer: 'Fixture Customer',
    items,
    coupon,
    subtotal,
    discount,
    tax,
    total
  });
}

test('a printed invoice matches the saved total and checkout GST on a mixed-rate order with a capped coupon', () => {
  const order = billedOrder([
    { id: 1, name: 'Rice', hsn: '1006', price: 1000, qty: 1 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 1000, qty: 1 }
  ], 'SAVE10');
  const { subtotal, discount, tax, cgst, sgst, total, rows } = invoice.computeInvoiceFigures(order);

  assert.deepEqual({ subtotal, discount, tax, cgst, sgst, total }, {
    subtotal: 2000, discount: 150, tax: 157.25, cgst: 78.63, sgst: 78.62, total: 2007.25
  });
  assert.deepEqual(rows.map(({ gstPercent, lineTax }) => ({ gstPercent, lineTax })), [
    { gstPercent: 5, lineTax: 46.25 },
    { gstPercent: 12, lineTax: 111 }
  ]);
  assert.equal(total, order.total);
  assert.equal(tax, order.tax);

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹2007\.25/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹157\.25/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('checkout caps SAVE10 and allocates it before calculating GST by HSN', () => {
  const items = [
    { id: 1, name: 'Rice', hsn: '1006', price: 500, qty: 2 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 1000, qty: 1 }
  ];
  const code = coupons.normalizeCode(' save10 ');
  const coupon = coupons.validate(code, pricing.subtotal(items));

  assert.equal(coupon.valid, true);
  assert.equal(coupon.code, 'SAVE10');
  assert.equal(coupon.discount, 150);

  const { lines, ...totals } = pricing.computeTotals(items, code);
  assert.deepEqual(totals, {
    subtotal: 2000, discount: 150, taxable: 1850,
    tax: 157.25, cgst: 78.63, sgst: 78.62, total: 2007.25
  });
  assert.deepEqual(lines, [
    {
      id: 1, name: 'Rice', hsn: '1006', gstPercent: 5,
      gross: 1000, discount: 75, taxable: 925, tax: 46.25, net: 971.25
    },
    {
      id: 2, name: 'Ghee', hsn: '0405', gstPercent: 12,
      gross: 1000, discount: 75, taxable: 925, tax: 111, net: 1036
    }
  ]);
});

test('invoice and checkout agree on a default-rate sale with no coupon', () => {
  const order = billedOrder([{ id: 1, name: 'Tea', hsn: '0902', price: 100, qty: 2 }]);
  const { rows, ...figures } = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures, {
    subtotal: 200, discount: 0, tax: 36, cgst: 18, sgst: 18, total: 236
  });
  assert.equal(order.total, 236);
  assert.equal(rows[0].gstPercent, 18);
  assert.equal(rows[0].lineTax, 36);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice uses saved HSN codes to render the same per-line GST as checkout', () => {
  const order = billedOrder([
    { id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 1 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 100, qty: 1 }
  ]);

  assert.equal(order.tax, 17);
  assert.equal(order.total, 217);
  const { rows, ...figures } = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures, {
    subtotal: 200, discount: 0, tax: 17, cgst: 8.5, sgst: 8.5, total: 217
  });
  assert.deepEqual(rows.map(({ hsn, gstPercent, lineTax }) => ({ hsn, gstPercent, lineTax })), [
    { hsn: '1006', gstPercent: 5, lineTax: 5 },
    { hsn: '0405', gstPercent: 12, lineTax: 12 }
  ]);

  const html = invoice.render(order);
  assert.match(html, /<td class="r">5%<\/td><td class="r">₹5\.00<\/td>/);
  assert.match(html, /<td class="r">12%<\/td><td class="r">₹12\.00<\/td>/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹17\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹217\.00/);
  assert.match(html, /Line GST breakdown reconstructed using current rates/);
});

test('invoice uses the saved capped percentage discount before tax', () => {
  const order = billedOrder([{ id: 1, name: 'Tea', hsn: '0902', price: 1000, qty: 2 }], 'SAVE10');

  assert.deepEqual({ discount: order.discount, tax: order.tax, total: order.total }, {
    discount: 150, tax: 333, total: 2183
  });
  const { discount, tax, cgst, sgst, total } = invoice.computeInvoiceFigures(order);
  assert.deepEqual({ discount, tax, cgst, sgst, total }, {
    discount: 150, tax: 333, cgst: 166.5, sgst: 166.5, total: 2183
  });
});

test('invoice preserves a saved zero discount when the coupon was not applied at checkout', () => {
  const items = [{ id: 1, name: 'Tea', hsn: '0902', price: 100, qty: 1 }];
  const order = billedOrder(items);

  assert.equal(coupons.validate('FLAT50', order.subtotal).valid, false);
  const { discount, tax, total } = invoice.computeInvoiceFigures({ ...order, coupon: 'FLAT50' });
  assert.deepEqual({ discount, tax, total }, { discount: 0, tax: 18, total: 118 });
});

test('invoice preserves a billed discount after the coupon is removed', () => {
  const order = billedOrder([{ id: 1, name: 'Tea', hsn: '0902', price: 300, qty: 1 }], 'FLAT50');
  const savedOrder = { ...order, coupon: 'RETIRED_COUPON' };
  const { discount, tax, total } = invoice.computeInvoiceFigures(savedOrder);

  assert.deepEqual({ discount, tax, total }, { discount: 50, tax: 45, total: 295 });
});

test('historical reprints preserve billed amounts when the old line GST cannot be reconstructed', () => {
  const order = billedOrder([{ id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 1 }]);
  const historicalOrder = { ...order, tax: 18, total: 118 };
  const html = invoice.render(historicalOrder);

  assert.match(html, /Invoice Total<\/td><td class="r">₹118\.00/);
  assert.match(html, /\(Total GST\)<\/td><td class="r">₹18\.00/);
  assert.match(html, /Line GST breakdown unavailable/);
  assert.doesNotMatch(html, /<td class="r">5%<\/td><td class="r">₹5\.00/);
});

test('an order with a recorded GST rate prints that rate even if the HSN slab differs', () => {
  const order = billedOrder([{ id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 1, gstRate: 0.18 }]);
  const html = invoice.render(order);

  assert.match(html, /<td class="r">18%<\/td><td class="r">₹18\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹118\.00/);
  assert.doesNotMatch(html, /Line GST breakdown (unavailable|reconstructed)/);
});

test('invoice interprets stored whole-percent, decimal, and zero GST overrides like checkout', () => {
  const items = [
    { id: 1, name: 'Whole percent', price: 100, qty: 1, gstRate: 5 },
    { id: 2, name: 'Decimal rate', price: 100, qty: 1, gstRate: 0.05 },
    { id: 3, name: 'Zero rate', price: 100, qty: 1, gstRate: 0 }
  ];

  assert.deepEqual(pricing.computeTotals(items).lines.map((line) => line.tax), [5, 5, 0]);
  const { rows, tax, total } = invoice.computeInvoiceFigures({ items });
  assert.deepEqual(rows.map((row) => row.gstPercent), [5, 5, 0]);
  assert.deepEqual(rows.map((row) => row.lineTax), [5, 5, 0]);
  assert.equal(tax, 10);
  assert.equal(total, 310);
});

test('invoice uses the same rounded line GST and CGST/SGST split as checkout', () => {
  const order = billedOrder([
    { id: 1, name: 'First line', price: 0.03, qty: 1 },
    { id: 2, name: 'Second line', price: 0.03, qty: 1 }
  ]);

  assert.equal(order.tax, 0.02);
  assert.equal(order.total, 0.08);
  const { rows, tax, cgst, sgst, total } = invoice.computeInvoiceFigures(order);
  assert.deepEqual(rows.map((row) => row.lineTax), [0.01, 0.01]);
  assert.deepEqual({ tax, cgst, sgst, total }, { tax: 0.02, cgst: 0.01, sgst: 0.01, total: 0.08 });
});

test('GST reconciliation skips cancelled orders and sums absolute total differences', () => {
  const matching = billedOrder([{ id: 1, name: 'Tea', hsn: '0902', price: 100, qty: 1 }]);
  const belowInvoice = { ...matching, id: 1002, total: 105 };
  const aboveInvoice = { ...matching, id: 1003, total: 177 };
  const { totalChecked, mismatchCount, totalDelta, rows } = reports.getGstReconciliation({
    orders: [
      belowInvoice,
      aboveInvoice,
      matching,
      { ...belowInvoice, id: 1004, status: 'cancelled' }
    ]
  });

  assert.deepEqual({ totalChecked, mismatchCount, totalDelta }, {
    totalChecked: 3, mismatchCount: 2, totalDelta: 72
  });
  assert.deepEqual(rows.map(({ orderId, delta, matched }) => ({ orderId, delta, matched })), [
    { orderId: 1002, delta: 13, matched: false },
    { orderId: 1003, delta: -59, matched: false },
    { orderId: 1001, delta: 0, matched: true }
  ]);
  assert.match(invoice.render(belowInvoice), /by \+₹13\.00/);
  assert.match(invoice.render(aboveInvoice), /by -₹59\.00/);
});

test('a GST-only discrepancy remains in reconciliation and flags unavailable line GST on the invoice', () => {
  const order = billedOrder([{ id: 1, name: 'Tea', hsn: '0902', price: 100, qty: 1 }]);
  const storedOrder = { ...order, tax: 17.99 };
  const { mismatchCount, totalDelta, rows } = reports.getGstReconciliation({ orders: [storedOrder] });

  assert.equal(mismatchCount, 1);
  assert.equal(totalDelta, 0);
  assert.equal(rows[0].matched, false);
  assert.equal(rows[0].ledgerTax, 17.99);
  assert.equal(rows[0].invoiceTax, 18);
  const html = invoice.render(storedOrder);
  assert.match(html, /\(Total GST\)<\/td><td class="r">₹17\.99/);
  assert.match(html, /Line GST breakdown unavailable/);
  assert.match(html, /recorded subtotal, discount, and GST do not add up to the recorded total/);
});
