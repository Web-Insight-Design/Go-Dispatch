/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useRef, useState } from 'react';
import { CheckCircle, Loader2 } from 'lucide-react';
import Sheet from './Sheet.js';
import type { Order, Payment, PricingConfig } from '../types.js';
import { REGIONS, townsIn } from '../regions.js';
import { formatAmount, quote } from '../pricing.js';

/**
 * Staff book a parcel that is already at the counter.
 *
 * Walk-ins and phone bookings. The parcel is on the scale, so the form asks
 * for the real weight and shows the price the server will charge (the same
 * `quote` function, the same rule). Booking creates it at the office,
 * weighed and, unless the recipient is paying, paid -- and hands straight
 * over to the label and receipt.
 */

type CounterPayment = 'momo' | 'cash' | 'recipient';

interface CounterBookingProps {
  token: string;
  pricing: PricingConfig | null;
  canTakePayment: boolean;
  onClose: () => void;
  onBooked: (order: Order, payments: Payment[]) => void;
}

/** randomUUID needs a secure context, which a LAN address in dev is not. */
function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const field =
  'w-full min-h-12 rounded-2xl border border-slate-200/80 bg-white px-3.5 text-sm text-slate-900 outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100 transition-colors';
const label = 'block text-xs font-medium uppercase tracking-wider text-slate-400 mb-1.5';

export default function CounterBooking({ token, pricing, canTakePayment, onClose, onBooked }: CounterBookingProps) {
  const [senderName, setSenderName] = useState('');
  const [senderPhone, setSenderPhone] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [region, setRegion] = useState('');
  const [town, setTown] = useState('');
  const [station, setStation] = useState('');
  const [weight, setWeight] = useState('');
  const [contents, setContents] = useState('');
  const [payment, setPayment] = useState<CounterPayment>(canTakePayment ? 'momo' : 'recipient');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  // One key per opened form, not per press: every retry of this booking carries
  // the same one. The form unmounts once it is booked, so the next is new.
  const idempotencyKey = useRef(newKey());

  const towns = region ? townsIn(region) : [];
  const kg = Number(weight);
  const price = useMemo(
    () => (pricing && kg > 0 ? quote(kg, pricing) : null),
    [pricing, kg]
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!region || !town) {
      setError('Choose the region and town it is going to.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/bookings/counter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          idempotencyKey: idempotencyKey.current,
          senderName,
          senderPhone,
          recipientName,
          recipientPhone,
          destinationRegion: region,
          dropoffAddress: station.trim() ? `${town}, ${station.trim()}` : `${town} bus station`,
          actualWeightKg: kg,
          packageDescription: contents.trim() || undefined,
          payment,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || 'Could not book it. Try again.');
        return;
      }
      onBooked(data.order, data.payments ?? []);
    } catch {
      setError('No connection to the server. Check the internet and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const payOptions: { value: CounterPayment; label: string; hint: string }[] = [
    ...(canTakePayment
      ? [
          { value: 'momo' as const, label: 'MoMo', hint: 'Sender paid by MoMo now' },
          { value: 'cash' as const, label: 'Cash', hint: 'Sender paid cash now' },
        ]
      : []),
    { value: 'recipient', label: 'Recipient pays', hint: 'We text the recipient the bill' },
  ];

  return (
    <Sheet
      open
      onClose={onClose}
      title="New booking"
      subtitle="Parcel brought to the office"
      footer={
        <button
          type="submit"
          form="counter_booking"
          disabled={submitting}
          className="btn-aurora w-full min-h-14 sm:min-h-12 flex items-center justify-center gap-2 rounded-2xl text-base sm:text-sm font-semibold text-white cursor-pointer disabled:opacity-60"
        >
          {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle className="h-5 w-5" />}
          Book and print label{price ? ` · ${formatAmount(price.total, price.currency)}` : ''}
        </button>
      }
    >
      <form id="counter_booking" onSubmit={submit} className="space-y-6">
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-slate-900">Sender</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="cb_sender_phone" className={label}>Phone</label>
              <input id="cb_sender_phone" required inputMode="tel" value={senderPhone} onChange={(e) => setSenderPhone(e.target.value)} placeholder="024 000 0000" className={field} />
            </div>
            <div>
              <label htmlFor="cb_sender_name" className={label}>Name</label>
              <input id="cb_sender_name" required value={senderName} onChange={(e) => setSenderName(e.target.value)} className={field} />
            </div>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-slate-900">Recipient</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="cb_recipient_name" className={label}>Name</label>
              <input id="cb_recipient_name" required value={recipientName} onChange={(e) => setRecipientName(e.target.value)} className={field} />
            </div>
            <div>
              <label htmlFor="cb_recipient_phone" className={label}>Phone</label>
              <input id="cb_recipient_phone" required inputMode="tel" value={recipientPhone} onChange={(e) => setRecipientPhone(e.target.value)} placeholder="020 000 0000" className={field} />
            </div>
            <div>
              <label htmlFor="cb_region" className={label}>Region</label>
              <select
                id="cb_region"
                required
                value={region}
                onChange={(e) => {
                  setRegion(e.target.value);
                  const t = townsIn(e.target.value);
                  setTown(t.length === 1 ? t[0] : '');
                }}
                className={field}
              >
                <option value="">Choose a region</option>
                {REGIONS.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="cb_town" className={label}>Town</label>
              <select id="cb_town" required value={town} onChange={(e) => setTown(e.target.value)} disabled={!region} className={`${field} disabled:bg-slate-50`}>
                <option value="">{region ? 'Choose a town' : 'Region first'}</option>
                {towns.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="cb_station" className={label}>Station (optional)</label>
              <input id="cb_station" value={station} onChange={(e) => setStation(e.target.value)} placeholder="e.g. VIP station" className={field} />
            </div>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-slate-900">Parcel</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="cb_weight" className={label}>Weight on the scale (kg)</label>
              <input id="cb_weight" required type="number" inputMode="decimal" min="0.01" max="100" step="0.01" value={weight} onChange={(e) => setWeight(e.target.value)} className={field} />
            </div>
            <div>
              <label htmlFor="cb_contents" className={label}>Contents</label>
              <input id="cb_contents" value={contents} onChange={(e) => setContents(e.target.value)} placeholder="e.g. Clothing, 1 box" className={field} />
            </div>
          </div>
          {price && (
            <p className="text-sm text-slate-600">
              {formatAmount(price.baseAmount, price.currency)} for the first {pricing!.includedKg} kg
              {price.extraKg > 0 && ` + ${price.extraKg} kg × ${formatAmount(pricing!.perExtraKgAmount, price.currency)}`}
              {' = '}<b className="font-mono text-slate-900">{formatAmount(price.total, price.currency)}</b>
            </p>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-slate-900">Payment</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup">
            {payOptions.map((o) => (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={payment === o.value}
                onClick={() => setPayment(o.value)}
                className={`min-h-11 rounded-full border px-4 text-sm font-medium transition-colors cursor-pointer ${
                  payment === o.value
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>
          <p className="text-sm text-slate-500">{payOptions.find((o) => o.value === payment)?.hint}</p>
        </fieldset>

        {error && <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">{error}</p>}
      </form>
    </Sheet>
  );
}
