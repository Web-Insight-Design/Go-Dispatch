/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'crypto';
import { asyncRouter } from '../http.js';
import { requireAdmin } from '../auth.js';
import { requirePermission } from '../permissions.js';
import { prisma } from '../prisma.js';
import { runAutomations } from '../automations.js';
import { withTrackingCode } from '../ids.js';
import { ORDER_RIDERS, serializeOrder, serializePayment, type OrderWithRider } from '../serialize.js';
import { can } from '../../capabilities.js';
import { OFFICE_ADDRESS } from '../../brand.js';
import { isRegion, REGION_NAMES } from '../../regions.js';
import { quote, sizeForWeight } from '../../pricing.js';
import { currentRule } from './pricing.js';
import { queueNotification } from '../notifications.js';
import { publicReadLimit, publicWriteLimit } from '../rateLimit.js';
import { storablePhone } from '../../phone.js';
import { LIMITS, bounded, optionalText, text, when } from '../validate.js';

export const bookingsRouter = asyncRouter();

/**
 * Bookings: one sender, one pickup, several parcels to different regions.
 *
 * Each parcel is still its own order with its own tracking code, rider and
 * status, because they travel separately and arrive on different days. The
 * booking groups them so the sender has one reference for the lot.
 *
 * Two rules from the way the office actually works:
 *
 *  - The price quoted here is an ESTIMATE. Parcels are weighed at the counter,
 *    and the weighed figure is what is charged. Nothing is dispatched before
 *    that happens, and the response says so explicitly so the customer is told
 *    rather than surprised.
 *  - The recipient pays, per parcel. Three parcels are three separate bills
 *    billed separately once each has been weighed, so no payment row is
 *    created up front.
 */

const MAX_PARCELS = 20;

/**
 * The booking response, in one place.
 *
 * A repeated submit is answered with this too, built from the booking that
 * already exists -- so a sender who tapped twice sees exactly what a sender who
 * tapped once sees, rather than an error about a duplicate they did not know
 * they made.
 */
function bookingResponse(
  booking: { reference: string },
  orders: OrderWithRider[]
) {
  return {
    success: true,
    reference: booking.reference,
    parcels: orders.map(serializeOrder),
    estimatedTotal: orders.reduce((sum, o) => sum + o.priceAmount, 0),
    currency: orders[0]?.currency ?? 'GHS',
    priceIsEstimate: true,
    note: 'This is an estimate. We weigh every parcel at our office and the weighed price is what the recipient pays.',
  };
}

/** Sender-facing reference, distinct from the per-parcel tracking codes. */
function bookingReference(): string {
  return `GDB-${crypto.randomInt(1000, 10000)}-${crypto.randomInt(100, 1000)}`;
}

bookingsRouter.post('/', publicWriteLimit, async (req, res) => {
  const {
    senderName,
    senderPhone,
    pickupAddress,
    pickupNotes,
    scheduledPickupAt,
    parcels,
    idempotencyKey,
  } = req.body ?? {};

  /**
   * A second press of Book must not book a second time.
   *
   * The form sends one key per filled-in form, not per submit, so every retry
   * of the same booking carries the same one. This is not a nicety: the
   * service sleeps after fifteen idle minutes, so the first booking of the
   * morning waits about a minute on a spinner. People press buttons again.
   *
   * Checked here for the common case, and caught again on the unique index
   * below for the real one -- two taps in flight at once both find nothing
   * here, and only the index can settle that.
   */
  const key = typeof idempotencyKey === 'string' && idempotencyKey.length <= 64
    ? idempotencyKey
    : null;

  if (key) {
    const already = await prisma.booking.findUnique({
      where: { idempotencyKey: key },
      include: { orders: { include: ORDER_RIDERS, orderBy: { createdAt: 'asc' } } },
    });
    if (already) return res.json(bookingResponse(already, already.orders));
  }

  // Typed, not merely present. `!senderName` is false for {} and for 123,
  // both of which used to reach Prisma and come back as a 500 about a mistake
  // the caller made and could have fixed.
  const name = text(senderName, LIMITS.name);
  const phone = text(senderPhone, LIMITS.phone);
  const pickup = text(pickupAddress, LIMITS.address);
  const notes = optionalText(pickupNotes, LIMITS.notes);

  if (!name || !phone || !pickup) {
    return res.status(400).json({ error: 'Your name, phone number and pickup address are required' });
  }
  if (notes === null) {
    return res.status(400).json({ error: `Pickup notes must be under ${LIMITS.notes} characters` });
  }
  if (!Array.isArray(parcels) || parcels.length === 0) {
    return res.status(400).json({ error: 'Add at least one parcel' });
  }
  if (parcels.length > MAX_PARCELS) {
    return res.status(400).json({ error: `That is more than ${MAX_PARCELS} parcels — please call us` });
  }

  const scheduled = when(scheduledPickupAt);
  if (!scheduled) {
    return res.status(400).json({ error: 'Invalid collection time' });
  }

  // Validate every parcel before writing any of them, and report the index so
  // the form can point at the row that is wrong rather than the whole booking.
  const checked: {
    region: string;
    dropoffAddress: string;
    dropoffNotes?: string;
    recipientName: string;
    recipientPhone: string;
    description: string;
    weightKg: number;
  }[] = [];

  for (let i = 0; i < parcels.length; i++) {
    const p = parcels[i] ?? {};
    const at = { parcel: i + 1 };

    if (!isRegion(p.destinationRegion)) {
      return res.status(400).json({ ...at, error: 'Choose a region we deliver to', allowed: REGION_NAMES });
    }
    const dropoff = text(p.dropoffAddress, LIMITS.address);
    if (!dropoff) {
      return res.status(400).json({ ...at, error: 'Delivery address is required' });
    }

    const recipientName = text(p.recipientName, LIMITS.name);
    const recipientPhone = text(p.recipientPhone, LIMITS.phone);
    if (!recipientName || !recipientPhone) {
      return res.status(400).json({ ...at, error: "The recipient's name and phone number are required" });
    }

    const dropoffNotes = optionalText(p.dropoffNotes, LIMITS.notes);
    if (dropoffNotes === null) {
      return res.status(400).json({ ...at, error: `Delivery notes must be under ${LIMITS.notes} characters` });
    }

    const description = optionalText(p.packageDescription, LIMITS.description);
    if (description === null) {
      return res.status(400).json({ ...at, error: `The description must be under ${LIMITS.description} characters` });
    }

    // Weight is bounded rather than merely positive: 100kg is the line above
    // which this stops being a parcel and becomes a phone call.
    const weightKg = bounded(p.packageWeightKg, 0.01, 100);
    if (weightKg === null) {
      return res.status(400).json({
        ...at,
        error:
          Number(p.packageWeightKg) > 100
            ? 'For parcels over 100kg, please call 054 030 4994'
            : 'Give us a rough weight so we can estimate',
      });
    }

    checked.push({
      region: p.destinationRegion,
      dropoffAddress: dropoff,
      dropoffNotes,
      recipientName,
      // Canonical where it can be. See src/phone.ts for why an unrecognised
      // number is kept as typed rather than refused.
      recipientPhone: storablePhone(recipientPhone),
      description: description ?? 'Parcel',
      weightKg,
    });
  }

  let rule;
  try {
    rule = await currentRule();
  } catch {
    return res.status(500).json({ error: 'Pricing is not configured' });
  }

  // Booking and every parcel land together: a booking that half-exists is
  // worse than one that failed outright.
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
    const booking = await tx.booking.create({
      data: {
        reference: bookingReference(),
        idempotencyKey: key,
        senderName: name,
        senderPhone: storablePhone(phone),
        pickupAddress: pickup,
        pickupNotes: notes ?? null,
        scheduledPickupAt: scheduled,
      },
    });

    const orders = [];
    for (const p of checked) {
      const estimate = quote(p.weightKg, rule).total;

      const order = await withTrackingCode((trackingCode) =>
        tx.order.create({
          data: {
            trackingCode,
            bookingId: booking.id,
            senderName: name,
            senderPhone: storablePhone(phone),
            pickupAddress: pickup,
            pickupNotes: notes ?? null,
            recipientName: p.recipientName,
            recipientPhone: p.recipientPhone,
            dropoffAddress: p.dropoffAddress,
            dropoffNotes: p.dropoffNotes ?? null,
            destinationRegion: p.region,
            packageSize: sizeForWeight(p.weightKg),
            packageWeightKg: p.weightKg,
            packageDescription: p.description,
            scheduledPickupAt: scheduled,
            // An estimate until the parcel is weighed. priceConfirmedAt stays
            // null, which is what marks it provisional everywhere else.
            priceAmount: estimate,
            currency: rule.currency,
            status: 'requested',
            paymentStatus: 'pending',
            // The person receiving it settles the bill after weighing, by
            // MoMo, before the parcel goes on a bus.
            payer: 'recipient',
            paymentTiming: 'on_delivery',
          },
        })
      );

      await tx.statusHistory.create({
        data: {
          orderId: order.id,
          status: 'requested',
          note: `Booked with ${booking.reference} — estimated ${rule.currency} ${(estimate / 100).toFixed(2)}, price confirmed on weighing`,
          changedByName: 'GO DISPATCH Automation',
        },
      });

      orders.push(order);
    }

    // One confirmation for the visit, carrying the reference that finds every
    // parcel in it — not one text per tracking code, all in the same second.
    //
    // ONLY when there is more than one. A single parcel gets nothing until a
    // rider is assigned, and that message is both the receipt and the
    // collection notice; sending this as well would be the duplicate the merge
    // was meant to remove.
    if (orders.length > 1) {
      await queueNotification(tx, 'booking_confirmed', orders[0], {
        bookingReference: booking.reference,
        parcelCount: orders.length,
      });
    }

    return { booking, orders };
    });
  } catch (err) {
    // The other tap won the race. Hand back what it created rather than an
    // error the sender cannot act on -- from their side the booking worked,
    // because it did.
    if (key && (err as { code?: string })?.code === 'P2002') {
      const winner = await prisma.booking.findUnique({
        where: { idempotencyKey: key },
        include: { orders: { include: ORDER_RIDERS, orderBy: { createdAt: 'asc' } } },
      });
      if (winner) return res.json(bookingResponse(winner, winner.orders));
    }
    throw err;
  }

  await runAutomations();

  const settled = await prisma.order.findMany({
    where: { bookingId: created.booking.id },
    include: ORDER_RIDERS,
    orderBy: { createdAt: 'asc' },
  });

  res.status(201).json(bookingResponse(created.booking, settled));
});

/* ---------------------------------------------------------------------------
   COUNTER BOOKING — staff book a parcel that is already on the office scale.

   A walk-in, or somebody who rang and then brought it in. The parcel skips
   the collection leg entirely, so it is created at `at_office`, weighed, and
   priced from the scale in one step -- there is no estimate to confirm later.

   `payment` decides who pays and when:
     cash | momo  the sender pays at the counter. A payment row is written and
                  the automation pass releases it to `paid` straight away.
     recipient    nothing is taken now. The recipient is sent the same bill a
                  weighed online booking gets, and the parcel waits at the
                  office like any other unpaid one.

   No new SMS is sent for a counter-paid parcel. The sender is standing at the
   desk holding the printed receipt, and the dispatch text still goes to both
   ends when it boards.
   --------------------------------------------------------------------------- */
const COUNTER_PAYMENTS = ['cash', 'momo', 'recipient'] as const;
type CounterPayment = (typeof COUNTER_PAYMENTS)[number];

/** The counter booking a key already made, in the shape the form expects. */
async function counterBookingFor(key: string) {
  const found = await prisma.booking.findUnique({
    where: { idempotencyKey: key },
    include: {
      orders: { include: { ...ORDER_RIDERS, payments: { orderBy: { createdAt: 'asc' } } } },
    },
  });
  const order = found?.orders[0];
  if (!order) return null;
  return { success: true, order: serializeOrder(order), payments: order.payments.map(serializePayment) };
}

bookingsRouter.post('/counter', requireAdmin, requirePermission('orders:write'), async (req, res) => {
  const b = req.body ?? {};
  const admin = req.admin!;

  // Pressing Book again after the connection dropped must not book, and
  // charge, a second time. Same key and same two checks as the public form,
  // and it is required: an unkeyed retry is exactly the case this is for.
  const key = text(b.idempotencyKey, 64);
  if (!key) return res.status(400).json({ error: 'Reload the console and try again' });
  const already = await counterBookingFor(key);
  if (already) return res.json(already);

  const senderName = text(b.senderName, LIMITS.name);
  const senderPhone = text(b.senderPhone, LIMITS.phone);
  const recipientName = text(b.recipientName, LIMITS.name);
  const recipientPhone = text(b.recipientPhone, LIMITS.phone);
  if (!senderName || !senderPhone) {
    return res.status(400).json({ error: "The sender's name and phone number are required" });
  }
  if (!recipientName || !recipientPhone) {
    return res.status(400).json({ error: "The recipient's name and phone number are required" });
  }
  if (!isRegion(b.destinationRegion)) {
    return res.status(400).json({ error: 'Choose a region we deliver to', allowed: REGION_NAMES });
  }
  const dropoff = text(b.dropoffAddress, LIMITS.address);
  if (!dropoff) {
    return res.status(400).json({ error: 'Say which town or station the recipient collects from' });
  }
  const description = optionalText(b.packageDescription, LIMITS.description);
  if (description === null) {
    return res.status(400).json({ error: `The description must be under ${LIMITS.description} characters` });
  }
  const weightKg = bounded(b.actualWeightKg, 0.01, 100);
  if (weightKg === null) {
    return res.status(400).json({
      error: Number(b.actualWeightKg) > 100 ? 'Over 100kg needs to be handled by arrangement' : 'Enter the weight from the scale',
    });
  }
  const payment = b.payment as CounterPayment;
  if (!COUNTER_PAYMENTS.includes(payment)) {
    return res.status(400).json({ error: 'Choose how it is being paid' });
  }
  if (payment !== 'recipient' && !can(admin.role, 'payments:write')) {
    return res.status(403).json({ error: 'Your role cannot take payments. Choose "Recipient pays" or ask a colleague.' });
  }

  let rule;
  try {
    rule = await currentRule();
  } catch {
    return res.status(500).json({ error: 'Pricing is not configured' });
  }
  const priced = quote(weightKg, rule).total;
  const now = new Date();
  const paidNow = payment !== 'recipient';

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
    const booking = await tx.booking.create({
      data: {
        reference: bookingReference(),
        idempotencyKey: key,
        senderName,
        senderPhone: storablePhone(senderPhone),
        pickupAddress: `${OFFICE_ADDRESS} (brought to the office)`,
        scheduledPickupAt: now,
      },
    });

    const order = await withTrackingCode((trackingCode) =>
      tx.order.create({
        data: {
          trackingCode,
          bookingId: booking.id,
          senderName,
          senderPhone: storablePhone(senderPhone),
          pickupAddress: `${OFFICE_ADDRESS} (brought to the office)`,
          recipientName,
          recipientPhone: storablePhone(recipientPhone),
          dropoffAddress: dropoff,
          destinationRegion: b.destinationRegion,
          packageSize: sizeForWeight(weightKg),
          packageWeightKg: weightKg,
          actualWeightKg: weightKg,
          packageDescription: description ?? 'Parcel',
          scheduledPickupAt: now,
          priceAmount: priced,
          priceConfirmedAt: now,
          currency: rule.currency,
          status: 'at_office',
          paymentStatus: paidNow ? 'paid' : 'pending',
          payer: paidNow ? 'sender' : 'recipient',
          paymentTiming: paidNow ? 'prepaid' : 'on_delivery',
        },
        include: ORDER_RIDERS,
      })
    );

    await tx.statusHistory.create({
      data: {
        orderId: order.id,
        status: 'at_office',
        note: `Booked at the counter and weighed at ${weightKg}kg — ${rule.currency} ${(priced / 100).toFixed(2)}`,
        changedByAdminId: admin.id,
        changedByName: admin.name,
      },
    });

    if (paidNow) {
      await tx.payment.create({
        data: {
          orderId: order.id,
          amount: priced,
          currency: rule.currency,
          provider: 'manual',
          status: 'success',
          paidAt: now,
          recordedByAdminId: admin.id,
          note: payment === 'cash' ? 'Cash at the counter' : 'MoMo at the counter',
        },
      });
    } else {
      await queueNotification(tx, 'payment_request', order);
    }

    return order;
    });
  } catch (err) {
    // Two presses in flight at once: the other one won, so answer with it.
    if ((err as { code?: string })?.code === 'P2002') {
      const winner = await counterBookingFor(key);
      if (winner) return res.json(winner);
    }
    throw err;
  }

  await runAutomations();

  const settled = await prisma.order.findUnique({
    where: { id: created.id },
    include: { ...ORDER_RIDERS, payments: { orderBy: { createdAt: 'asc' } } },
  });

  res.status(201).json({
    success: true,
    order: serializeOrder(settled!),
    payments: settled!.payments.map(serializePayment),
  });
});

/* ---------------------------------------------------------------------------
   WEIGH-IN — the office scale sets the real price.
   --------------------------------------------------------------------------- */
bookingsRouter.patch('/parcels/:id/weight', requireAdmin, requirePermission('orders:write'), async (req, res) => {
  const weightKg = Number(req.body?.actualWeightKg);
  if (!Number.isFinite(weightKg) || weightKg <= 0) {
    return res.status(400).json({ error: 'Enter the weight from the scale' });
  }
  if (weightKg > 100) {
    return res.status(400).json({ error: 'Over 100kg needs to be handled by arrangement' });
  }

  const existing = await prisma.order.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: 'Parcel not found' });

  // Re-pricing something already paid for would leave the ledger disagreeing
  // with the order.
  if (existing.paymentStatus === 'paid') {
    return res.status(400).json({ error: 'This parcel has already been paid for and cannot be re-priced' });
  }

  let rule;
  try {
    rule = await currentRule();
  } catch {
    return res.status(500).json({ error: 'Pricing is not configured' });
  }

  const priced = quote(weightKg, rule).total;
  const was = existing.priceAmount;

  const updated = await prisma.$transaction(async (tx) => {
    /**
     * Weighing IS the parcel being at the office.
     *
     * A parcel still marked `picked_up` is one whose rider dropped it and did
     * not tap anything — which is most of them, since nothing hands couriers
     * their links yet. Moving it here rather than making somebody press a
     * second button also frees that rider on the next automation pass, which
     * is the honest state: they are standing in the office with empty hands.
     */
    const status = existing.status === 'picked_up' ? 'at_office' : existing.status;

    const order = await tx.order.update({
      where: { id: existing.id },
      data: {
        actualWeightKg: weightKg,
        packageSize: sizeForWeight(weightKg),
        priceAmount: priced,
        currency: rule.currency,
        priceConfirmedAt: new Date(),
        status,
      },
      include: ORDER_RIDERS,
    });

    await tx.statusHistory.create({
      data: {
        orderId: order.id,
        status: order.status,
        note:
          priced === was
            ? `Weighed at ${weightKg}kg — price unchanged at ${rule.currency} ${(priced / 100).toFixed(2)}`
            : `Weighed at ${weightKg}kg — price ${rule.currency} ${(was / 100).toFixed(2)} to ${(priced / 100).toFixed(2)}`,
        changedByAdminId: req.admin!.id,
        changedByName: req.admin!.name,
      },
    });

    /**
     * The bill, and it goes out EVERY time — not only when the price moved.
     *
     * Under the old door-delivery model this message was a courtesy: it warned
     * a customer that a parcel weighed more than they said before we charged
     * them the difference. Now it is the invoice. Nothing goes on a bus until
     * it is paid for, so a parcel that is weighed and never billed is a parcel
     * that sits on a shelf while everyone waits for the other to move.
     *
     * `previousAmount` is passed only when the figure actually changed, which
     * is what lets the template say "not GHS 50.00" rather than inventing a
     * comparison out of an estimate that happened to be right.
     */
    await queueNotification(
      tx,
      'payment_request',
      order,
      priced !== was ? { previousAmount: was } : {}
    );

    return order;
  });

  res.json({
    success: true,
    order: serializeOrder(updated),
    previousAmount: was,
    changed: priced !== was,
  });
});

/* ---------------------------------------------------------------------------
   A sender's whole booking, by reference. Public: the reference is the secret.
   --------------------------------------------------------------------------- */
bookingsRouter.get('/:reference', publicReadLimit, async (req, res) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference.trim().toUpperCase() },
    include: { orders: { include: ORDER_RIDERS, orderBy: { createdAt: 'asc' } } },
  });

  if (!booking) return res.status(404).json({ error: 'No booking found with that reference' });

  res.json({
    reference: booking.reference,
    senderName: booking.senderName,
    pickupAddress: booking.pickupAddress,
    scheduledPickupAt: booking.scheduledPickupAt.toISOString(),
    parcels: booking.orders.map(serializeOrder),
    total: booking.orders.reduce((sum, o) => sum + o.priceAmount, 0),
    allConfirmed: booking.orders.every((o) => o.priceConfirmedAt !== null),
  });
});
