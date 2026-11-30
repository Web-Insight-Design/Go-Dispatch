/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import qrcode from 'qrcode-generator';
import { Printer, Send, X } from 'lucide-react';
import type { Order, Payment } from '../types.js';
import { BRAND_TAGLINE, CONTACT_PHONE, PUBLIC_ORIGIN, OFFICE_ADDRESS, smsTrackingLink } from '../brand.js';
import { ALL_TOWNS } from '../regions.js';
import { formatPhone, toMsisdn } from '../phone.js';
import { formatAmount } from '../pricing.js';

/**
 * The parcel label and the customer's receipt, on one A4 sheet (option L3).
 *
 * Top half is the label: cut it off and tape it to the parcel. It is read at
 * the bus station, so the town and the recipient's number are the biggest
 * things on it, and it is black only so any office printer can do it.
 * Bottom half is the receipt the sender takes away.
 *
 * There is no PDF library. The browser's print dialog already offers "Save as
 * PDF", so the printed sheet and the downloaded file are the same thing.
 *
 * HOW PRINTING ISOLATES THIS: the overlay is portalled straight into <body>
 * with the class `gd-print`, and the print stylesheet in index.css hides every
 * other child of <body>. Anything marked `no-print` (the toolbar) is hidden
 * too, which leaves exactly one A4 page.
 */

interface PrintSlipProps {
  order: Order;
  payments: Payment[];
  onClose: () => void;
}

/** The big word on the label: the town, if the address names one we serve. */
function destinationTown(order: Order): string {
  const address = order.dropoffAddress.toLowerCase();
  const town = ALL_TOWNS.find((t) => address.includes(t.toLowerCase()));
  return town ?? order.destinationRegion ?? order.dropoffAddress;
}

function methodOf(p: Payment): string {
  if (p.provider === 'momo') return 'MoMo';
  return p.note?.toLowerCase().startsWith('cash') ? 'Cash' : 'MoMo';
}

function Qr({ value, size }: { value: string; size: number }) {
  const cells = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    const dark: [number, number][] = [];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) dark.push([x, y]);
    return { n, dark };
  }, [value]);

  return (
    <svg width={size} height={size} viewBox={`0 0 ${cells.n} ${cells.n}`} shapeRendering="crispEdges" role="img" aria-label="QR code to the tracking page">
      <rect width={cells.n} height={cells.n} fill="#fff" />
      {cells.dark.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={1.02} height={1.02} fill="#000" />
      ))}
    </svg>
  );
}

function Wordmark({ size = 14 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="inline-grid place-items-center rounded-[5px] bg-black" style={{ width: size * 1.6, height: size * 1.6 }}>
        <svg width={size * 1.05} height={size * 1.05} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 5.5 11 12l-6.5 6.5" />
          <path d="M13 5.5 19.5 12 13 18.5" />
        </svg>
      </span>
      <span className="uppercase leading-none tracking-[0.13em]" style={{ fontSize: size }}>
        <span className="font-semibold">Go</span> Dispatch
      </span>
    </span>
  );
}

export default function PrintSlip({ order, payments, onClose }: PrintSlipProps) {
  /**
   * PAID or UNPAID is chosen by whoever prints, never worked out from the
   * order, and nothing is chosen for them: the owner's decision. It changes
   * the paper and the WhatsApp text only. It records no payment, which is why
   * the toolbar says so when the choice disagrees with the order.
   */
  const [stamp, setStamp] = useState<'paid' | 'unpaid' | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /**
   * The saved file is named after the parcel: "GD-4821-330 Kwabena Owusu".
   *
   * Browsers take the PDF's filename from the document title, so the title is
   * ours while the sheet is open and goes back when it closes. Characters a
   * Windows filename cannot hold are dropped rather than left to the browser.
   */
  useEffect(() => {
    const before = document.title;
    const name = order.recipientName.replace(/[\\/:*?"<>|.]/g, ' ').replace(/\s+/g, ' ').trim();
    document.title = `${order.trackingCode} ${name}`.trim();
    return () => {
      document.title = before;
    };
  }, [order.trackingCode, order.recipientName]);

  const town = destinationTown(order);
  const weight = order.actualWeightKg ?? order.packageWeightKg;
  const weighed = order.actualWeightKg !== undefined;
  const paid = stamp === 'paid';
  const recordedPaid = order.paymentStatus === 'paid';
  const disagrees = stamp !== null && paid !== recordedPaid;
  const docTitle = stamp === 'unpaid' ? 'Bill' : 'Receipt';
  const settled = payments.filter((p) => p.status === 'success');
  const lastPaid = settled[settled.length - 1];
  const trackUrl = `${PUBLIC_ORIGIN}/t/${order.trackingCode}`;
  const amount = formatAmount(order.priceAmount, order.currency);
  const printedAt = new Date().toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  const whatsappText = [
    `GO DISPATCH ${docTitle.toLowerCase()}`,
    `Tracking code: ${order.trackingCode}`,
    `To: ${order.recipientName}, ${town}`,
    `Weight: ${weight} kg`,
    paid
      ? `Paid: ${amount}${lastPaid ? ` (${methodOf(lastPaid)})` : ''}`
      : `To pay: ${amount} by MoMo to ${CONTACT_PHONE}, reference ${order.trackingCode}`,
    `Your recipient collects it at the ${town} bus station. We text you both when it is on the bus.`,
    `Track: ${smsTrackingLink(order.trackingCode)}`,
  ].join('\n');
  const senderMsisdn = toMsisdn(order.senderPhone);
  const whatsappHref = senderMsisdn
    ? `https://wa.me/${senderMsisdn}?text=${encodeURIComponent(whatsappText)}`
    : null;

  return createPortal(
    <div className="gd-print fixed inset-0 z-[60] overflow-auto bg-slate-900/70" role="dialog" aria-modal="true" aria-label="Label and receipt">
      {/* Toolbar — screen only. */}
      <div className="no-print sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-white px-4 py-3 shadow">
        <div className="min-w-0">
          <p className="font-mono text-sm font-semibold text-slate-900">{order.trackingCode}</p>
          {stamp === null ? (
            <p className="text-xs font-medium text-amber-700">Choose Paid or Unpaid to print or send.</p>
          ) : disagrees ? (
            <p className="text-xs font-medium text-amber-700" role="alert">
              The order is recorded as {recordedPaid ? 'paid' : 'not paid'}. This changes the paper only, not the order.
            </p>
          ) : (
            <p className="text-xs text-slate-500">Choose "Save as PDF" in the print dialog to download it.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-slate-200 p-1" role="group" aria-label="Stamp on the label">
            {(['paid', 'unpaid'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={stamp === v}
                onClick={() => setStamp(v)}
                className={`min-h-9 rounded-lg px-4 text-sm font-semibold capitalize transition-colors cursor-pointer ${
                  stamp === v ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {v}
              </button>
            ))}
          </div>
          <button
            onClick={() => window.print()}
            disabled={stamp === null}
            className="btn-aurora flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Printer className="h-4 w-4" /> Print / Save PDF
          </button>
          {whatsappHref && stamp !== null && (
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Send className="h-4 w-4" /> Send {docTitle.toLowerCase()} on WhatsApp
            </a>
          )}
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div className="mx-auto w-max p-4 sm:p-8 print:p-0">
        <div className="gd-a4 bg-white text-black shadow-2xl flex flex-col" style={{ width: '210mm', height: '297mm', padding: '12mm' }}>

          {/* ---------- LABEL ---------- */}
          <div className="flex flex-col border-[0.7mm] border-black" style={{ height: '128mm' }}>
            <div className="flex items-center justify-between border-b-[0.7mm] border-black px-[5mm] py-[3mm]">
              <Wordmark size={15} />
              {/* PAID is solid and UNPAID is outlined, so the two differ in
                  shape and not only in two letters, on a black-only print. */}
              {stamp !== null && (
              <span className="flex items-center gap-[3mm]">
                {!paid && (
                  <span className="text-right text-[9pt] font-bold leading-tight">
                    {order.payer === 'recipient' ? 'Recipient pays' : 'Sender pays'}<br />
                    <span className="font-mono text-[11pt]">{amount}</span>
                  </span>
                )}
                <span className={`border-[0.6mm] border-black px-[2.5mm] py-[0.5mm] text-[15pt] font-black tracking-[0.12em] ${paid ? 'bg-black text-white' : ''}`}>
                  {paid ? 'PAID' : 'UNPAID'}
                </span>
              </span>
              )}
            </div>

            <div className="flex min-h-0 flex-1">
              <div className="flex min-w-0 flex-1 flex-col border-r border-black px-[5mm] py-[4mm]">
                <span className="text-[8pt] font-bold uppercase tracking-[0.14em]">Bus to</span>
                <span className="break-words text-[44pt] font-black uppercase leading-[0.95] tracking-[-0.01em]">{town}</span>
                {order.destinationRegion && (
                  <span className="mt-[1mm] text-[10pt] font-bold uppercase tracking-[0.18em]">{order.destinationRegion} region</span>
                )}

                <span className="mt-[5mm] text-[8pt] font-bold uppercase tracking-[0.14em]">Recipient collects · call on arrival</span>
                <span className="text-[19pt] font-extrabold leading-tight">{order.recipientName}</span>
                <span className="font-mono text-[20pt] font-bold">{formatPhone(order.recipientPhone)}</span>
                <span className="mt-[1mm] text-[9pt]">{order.dropoffAddress}</span>

                <span className="mt-auto pt-[3mm] text-[9pt]">
                  <b>From</b> {order.senderName} · {formatPhone(order.senderPhone)} · {OFFICE_ADDRESS}
                </span>
              </div>
              <div className="flex w-[42mm] shrink-0 flex-col items-center justify-center gap-[2mm] p-[3mm]">
                <Qr value={trackUrl} size={130} />
                <span className="text-center text-[8pt]">Scan to track</span>
              </div>
            </div>

            <div className="flex items-center justify-between border-t-[0.7mm] border-black px-[5mm] py-[2.5mm]">
              <span className="font-mono text-[18pt] font-bold tracking-[0.1em]">{order.trackingCode}</span>
              <span className="text-right text-[10pt]">
                <b>{weight} kg</b> · <span className="capitalize">{order.packageSize}</span> · {order.packageDescription}
              </span>
            </div>
          </div>

          {/* ---------- CUT LINE ---------- */}
          <div className="relative my-[7mm] border-t border-dashed border-neutral-500" style={{ marginInline: '-12mm' }}>
            <span className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white px-[3mm] text-[8pt] tracking-[0.12em] text-neutral-600">
              ✂ CUT HERE · TAPE THE TOP PART ONTO THE PARCEL
            </span>
          </div>

          {/* ---------- RECEIPT ---------- */}
          <div className="flex min-h-0 flex-1 flex-col text-[10pt]">
            <div className="flex items-start justify-between gap-[6mm]">
              <div>
                <Wordmark size={12} />
                <p className="mt-[2mm] text-[9pt] text-neutral-600">{BRAND_TAGLINE} · {OFFICE_ADDRESS} · {CONTACT_PHONE}</p>
              </div>
              <div className="text-right">
                <p className="text-[16pt] font-extrabold">{docTitle}</p>
                <p className="font-mono text-[12pt] font-bold">{order.trackingCode}</p>
                <p className="text-[9pt] text-neutral-600">{printedAt}</p>
              </div>
            </div>

            <div className="mt-[7mm] grid grid-cols-2 gap-x-[10mm]">
              <dl className="space-y-[1.5mm]">
                {[
                  ['Sender', `${order.senderName} · ${formatPhone(order.senderPhone)}`],
                  ['Recipient', `${order.recipientName} · ${formatPhone(order.recipientPhone)}`],
                  ['Collects at', order.dropoffAddress],
                  ['Contents', order.packageDescription],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-[4mm] border-b border-neutral-200 pb-[1.5mm]">
                    <dt className="shrink-0 text-neutral-600">{k}</dt>
                    <dd className="min-w-0 text-right">{v}</dd>
                  </div>
                ))}
              </dl>
              <dl className="space-y-[1.5mm]">
                <div className="flex justify-between border-b border-neutral-200 pb-[1.5mm]">
                  <dt className="text-neutral-600">Delivery to {town}</dt>
                  <dd className="font-mono">{(order.priceAmount / 100).toFixed(2)}</dd>
                </div>
                <div className="flex justify-between border-b border-neutral-200 pb-[1.5mm]">
                  <dt className="text-neutral-600">Weight</dt>
                  <dd className="font-mono">{weight} kg{weighed ? '' : ' (declared)'}</dd>
                </div>
                <div className="flex justify-between border-b-2 border-black pb-[1.5mm] text-[13pt] font-extrabold">
                  <dt>Total {order.currency}</dt>
                  <dd className="font-mono">{(order.priceAmount / 100).toFixed(2)}</dd>
                </div>
                {paid ? (
                  <div className="flex justify-between">
                    <dt className="font-bold">Paid{lastPaid ? ` · ${methodOf(lastPaid)}` : ''}</dt>
                    <dd className="text-right text-neutral-600">
                      {lastPaid?.paidAt
                        ? new Date(lastPaid.paidAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
                        : ''}
                    </dd>
                  </div>
                ) : stamp === 'unpaid' && (
                  <p className="font-bold">
                    Not paid yet. Pay {amount} by MoMo to {CONTACT_PHONE} with reference{' '}
                    <span className="font-mono">{order.trackingCode}</span>.
                  </p>
                )}
              </dl>
            </div>

            <div className="mt-auto flex items-end justify-between gap-[6mm] border-t border-neutral-300 pt-[4mm]">
              <p className="max-w-[120mm] text-[9.5pt] leading-snug text-neutral-700">
                Your recipient collects it at the {town} bus station. We text you both the moment it is on the bus.
                Track it any time at <b className="whitespace-nowrap text-black">{smsTrackingLink(order.trackingCode)}</b>.
                Questions: {CONTACT_PHONE}, call or WhatsApp.
              </p>
              <Qr value={trackUrl} size={72} />
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
