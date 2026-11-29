/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Layers,
  Search, 
  Filter, 
  TrendingUp, 
  User, 
  Phone, 
  MapPin, 
  Package, 
  FileText, 
  CheckCircle, 
  ArrowRight, 
  Loader2, 
  Settings, 
  Clock, 
  X,
  CreditCard,
  Truck,
  Edit2,
  ChevronRight,
  ClipboardList,
  AlertCircle,
  Menu,
  LogOut,
  ExternalLink,
  Users,
  Bike,
  ShieldCheck,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  Undo2,
  ChevronUp,
  HelpCircle,
  Plus,
  Printer,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  Order,
  Payment,
  StatusHistory,
  PricingConfig,
  DashboardStats,
  OrderStatus,
  PaymentStatus,
  PackageSize,
  AdminUser,
  FleetRider
} from '../types.js';
import { riderLegOf, LIVE_ORDER_STATUSES } from '../types.js';
import { can } from '../capabilities.js';
import { AUTOMATION_ACTOR } from '../brand.js';
import { advanceStatus, checkUndo, nextStatuses } from '../transitions.js';
import { quote, formatAmount } from '../pricing.js';
import type { Capability } from '../capabilities.js';
import SelectModal from './SelectModal.js';
import FleetManagement from './FleetManagement.js';
import StaffManagement from './StaffManagement.js';
import AccountSecurity from './AccountSecurity.js';
import Tooltip from './Tooltip.js';
import DateModal from './DateModal.js';
import { useLiveRefresh } from '../hooks/useLiveRefresh.js';
import Sheet from './Sheet.js';
import CounterBooking from './CounterBooking.js';
import PrintSlip from './PrintSlip.js';
import Tour, { tourSeen, markTourSeen } from './Tour.js';
import type { TourStep } from './Tour.js';
import { formatPhone } from '../phone.js';

interface AdminDashboardProps {
  token: string;
  user: AdminUser | null;
  onLogout: () => void;
}

// Order status list in correct workflow order.
// `dot` is the solid colour used by the pipeline distribution bar and status dots.
// Labels say what somebody in the office would say out loud, not what the enum
// is called: a parcel is "at the office", not "at_office", and the last state
// is "On the bus" because that is the fact staff are checking for.
const STATUS_ORDER: { key: OrderStatus; label: string; bg: string; text: string; dot: string }[] = [
  { key: 'requested', label: 'Requested', bg: 'bg-slate-500/10 border border-slate-500/20', text: 'text-slate-600', dot: 'bg-slate-500' },
  { key: 'confirmed', label: 'Confirmed', bg: 'bg-amber-500/10 border border-amber-500/20', text: 'text-amber-600', dot: 'bg-amber-500' },
  { key: 'queued', label: 'For collection', bg: 'bg-blue-500/10 border border-blue-500/20', text: 'text-blue-600', dot: 'bg-blue-500' },
  { key: 'picked_up', label: 'Collected', bg: 'bg-fuchsia-500/10 border border-fuchsia-500/20', text: 'text-fuchsia-600', dot: 'bg-fuchsia-500' },
  { key: 'at_office', label: 'At the office', bg: 'bg-orange-500/10 border border-orange-500/20', text: 'text-orange-600', dot: 'bg-orange-500' },
  { key: 'paid', label: 'Paid', bg: 'bg-teal-500/10 border border-teal-500/20', text: 'text-teal-600', dot: 'bg-teal-500' },
  { key: 'to_station', label: 'To the station', bg: 'bg-sky-500/10 border border-sky-500/20', text: 'text-sky-600', dot: 'bg-sky-500' },
  { key: 'dispatched', label: 'On the bus', bg: 'bg-emerald-500/10 border border-emerald-500/20', text: 'text-emerald-600', dot: 'bg-emerald-500' },
  { key: 'cancelled', label: 'Cancelled', bg: 'bg-rose-500/10 border border-rose-500/20', text: 'text-rose-600', dot: 'bg-rose-500' },

  // Retired with the door-delivery model. Kept at the end so an old row still
  // renders with a name and a colour rather than falling through to raw enum
  // text -- they are gone from the workflow, not from the database.
  { key: 'awaiting_payment', label: 'Awaiting payment (old)', bg: 'bg-slate-500/10 border border-slate-400/20', text: 'text-slate-500', dot: 'bg-slate-400' },
  { key: 'in_transit', label: 'In transit (old)', bg: 'bg-slate-500/10 border border-slate-400/20', text: 'text-slate-500', dot: 'bg-slate-400' },
  { key: 'delivered', label: 'Delivered (old)', bg: 'bg-slate-500/10 border border-slate-400/20', text: 'text-slate-500', dot: 'bg-slate-400' },
];

/** The statuses the board offers as filters and moves. Retired ones excluded. */
const LIVE_STATUS_ORDER = STATUS_ORDER.filter((s) => LIVE_ORDER_STATUSES.includes(s.key));

type SubTab = 'overview' | 'pipeline' | 'payments' | 'fleet' | 'pricing' | 'staff' | 'account' | 'guide';

/**
 * One day's money, split by where it physically is.
 *
 * The split is by who put the row there: `recordedByStaff` is money somebody at
 * the office saw and keyed in, `automatic` is a provider callback settling a
 * bill with no human involved.
 *
 * It used to be "in the office" versus "with a courier". Nothing is paid at a
 * door any more -- the parcel is weighed at the office, billed by SMS, and
 * settled by MoMo before it goes on a bus -- so the question the panel answers
 * changed with the workflow.
 *
 * `owing` is the number to watch: parcels weighed, billed, and stuck at the
 * office because nobody has paid. They are going nowhere until they clear.
 */
interface DayCash {
  date: string;
  currency: string;
  total: number;
  count: number;
  inOffice: { amount: number; count: number };
  recordedByStaff: { amount: number; count: number };
  automatic: { amount: number; count: number };
  lines: {
    trackingCode: string;
    amount: number;
    provider: string;
    at: string;
    recordedBy: string;
    note?: string;
  }[];
  owing: {
    amount: number;
    count: number;
    orders: { trackingCode: string; amount: number; payer?: string; waitingSince: string }[];
  };
}

/**
 * The console's sections, in sidebar order.
 *
 * One list drives all three places a section is named — the desktop sidebar,
 * the mobile section menu, and the page heading — so they cannot drift apart.
 * `capability` gates visibility; a section without one is open to every role.
 */
const NAV_ITEMS: {
  key: SubTab;
  label: string;
  title: string;
  icon: LucideIcon;
  capability?: Capability;
}[] = [
  { key: 'overview', label: 'Overview', title: 'Overview', icon: TrendingUp },
  { key: 'pipeline', label: 'Dispatch board', title: 'Dispatch board', icon: Layers },
  { key: 'payments', label: 'Payments', title: 'Payments ledger', icon: CreditCard, capability: 'payments:read' },
  { key: 'fleet', label: 'Fleet', title: 'Fleet', icon: Bike, capability: 'riders:read' },
  { key: 'pricing', label: 'Pricing', title: 'Pricing', icon: Settings, capability: 'pricing:write' },
  { key: 'staff', label: 'Staff accounts', title: 'Staff accounts', icon: Users, capability: 'staff:manage' },
  { key: 'account', label: 'My account', title: 'My account', icon: ShieldCheck },
  // Last, and open to every role: it is where the tour is started from again.
  { key: 'guide', label: 'Guided tour', title: 'Guided tour', icon: HelpCircle },
];

/**
 * Remembers that this browser has been shown the console tour. The `v1` is
 * there to be bumped: if the console changes enough that the tour is worth
 * offering again, a new key offers it to everybody once more.
 */
const TOUR_KEY = 'gd_tour_console_v1';

export default function AdminDashboard({ token, user, onLogout }: AdminDashboardProps) {
  const userInitials = (user?.name || 'A')
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  // Which section of the console is open
  const [activeSubTab, setActiveSubTab] = useState<SubTab>('overview');
  // Mobile only: the section menu that replaces the sidebar below lg
  const [sectionMenuOpen, setSectionMenuOpen] = useState(false);
  // Desktop: the sidebar collapses to an icon rail. Remembered across visits —
  // someone working on a small laptop should not re-collapse it every time.
  const [railed, setRailed] = useState(() => {
    try { return localStorage.getItem('gd_admin_rail') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('gd_admin_rail', railed ? '1' : '0'); } catch { /* private mode */ }
  }, [railed]);

  // Which controls this role may see. The server enforces the same table; this
  // only stops the console offering buttons that would come back 403.
  const canSeePayments = can(user?.role, 'payments:read');
  const canSeeRevenue = can(user?.role, 'revenue:read');
  const canWriteOrders = can(user?.role, 'orders:write');
  const canRecordPayment = can(user?.role, 'payments:write');
  const canSetPricing = can(user?.role, 'pricing:write');
  const canSeeRiders = can(user?.role, 'riders:read');
  const canManageStaff = can(user?.role, 'staff:manage');

  // The sections this role may open, in sidebar order. Memoised on the role so
  // the guard effect below runs on a role change, not on every render.
  const visibleNavItems = useMemo(
    () => NAV_ITEMS.filter((item) => !item.capability || can(user?.role, item.capability)),
    [user?.role]
  );

  const activeNavItem =
    visibleNavItems.find((item) => item.key === activeSubTab) ?? visibleNavItems[0];

  /**
   * Switch section. Closes the mobile menu and clears the status filter when
   * entering the dispatch board, so arriving from a status tile on the overview
   * does not leave a stale filter applied.
   */
  const goToSection = (key: SubTab) => {
    setActiveSubTab(key);
    setSectionMenuOpen(false);
    if (key === 'pipeline') setStatusFilter('');
  };

  // A role that loses access to the section it is standing on gets moved off it.
  useEffect(() => {
    if (!visibleNavItems.some((item) => item.key === activeSubTab)) {
      setActiveSubTab('overview');
    }
  }, [activeSubTab, visibleNavItems]);

  // Loading indicator states
  const [loadingStats, setLoadingStats] = useState(true);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [loadingPayments, setLoadingPayments] = useState(true);
  const [loadingPricing, setLoadingPricing] = useState(true);

  // Loaded server-side datasets
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  /**
   * The day's takings, for the six o'clock question: how much money should be
   * in the box, and who is holding the rest of it?
   */
  const [dayCash, setDayCash] = useState<DayCash | null>(null);
  const [cashDate, setCashDate] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [cashOpen, setCashOpen] = useState(false);

  /**
   * Set when the server capped the list it sent. Filters and paging both run
   * in the browser, so a capped list silently loses the oldest rows — and a
   * screen that quietly hides records is worse than one that admits it.
   */
  const [listTruncated, setListTruncated] = useState<number | null>(null);

  const [payments, setPayments] = useState<(Payment & { trackingCode: string; senderName: string; senderPhone: string })[]>([]);
  const [pricing, setPricing] = useState<PricingConfig | null>(null);
  const [allOrdersForStats, setAllOrdersForStats] = useState<Order[]>([]);
  const [allPaymentsForStats, setAllPaymentsForStats] = useState<any[]>([]);

  // Filters for orders list/pipeline
  const [searchFilter, setSearchFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [startDateFilter, setStartDateFilter] = useState('');
  const [endDateFilter, setEndDateFilter] = useState('');

  // Selected Order Detail Drawer / Inspect Panel state
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedOrderDetails, setSelectedOrderDetails] = useState<{
    order: Order;
    history: StatusHistory[];
    payments: Payment[];
  } | null>(null);
  const [loadingOrderDetails, setLoadingOrderDetails] = useState(false);

  // Counter booking, and the label + receipt sheet it (or any weighed order)
  // opens. Printing holds its own copy of the order so it survives the order
  // sheet closing underneath it.
  const [counterOpen, setCounterOpen] = useState(false);
  const [printing, setPrinting] = useState<{ order: Order; payments: Payment[] } | null>(null);

  // Action input states inside Drawer
  const [statusNote, setStatusNote] = useState('');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  // Set for two seconds after the payment reference is copied, so the button
  // can say so. There is no reference to type any more: it is the tracking code.
  const [copiedPaymentRef, setCopiedPaymentRef] = useState(false);
  const [submittingStatus, setSubmittingStatus] = useState(false);
  const [submittingPayment, setSubmittingPayment] = useState(false);

  // Weigh-in. The office scale is what the customer is actually charged from —
  // everything before it is the estimate the booking form quoted.
  const [scaleWeight, setScaleWeight] = useState('');
  const [submittingWeight, setSubmittingWeight] = useState(false);
  const [weighNotice, setWeighNotice] = useState('');

  // The fleet, for handing a parcel to a different courier.
  const [fleet, setFleet] = useState<FleetRider[]>([]);
  const [submittingRider, setSubmittingRider] = useState(false);
  const [riderNotice, setRiderNotice] = useState('');

  // The bus. The last thing that happens to a parcel.
  const [submittingBus, setSubmittingBus] = useState(false);
  const [busNotice, setBusNotice] = useState('');

  // Pricing configuration inputs
  const [baseRateInput, setBaseRateInput] = useState('');
  const [includedKgInput, setIncludedKgInput] = useState('');
  const [perExtraKgInput, setPerExtraKgInput] = useState('');
  const [submittingPricing, setSubmittingPricing] = useState(false);
  const [pricingSuccessMsg, setPricingSuccessMsg] = useState('');

  // Pagination (10 per page) for the pipeline table and payments ledger
  const PAGE_SIZE = 10;
  const [pipelinePage, setPipelinePage] = useState(1);
  const [paymentsPage, setPaymentsPage] = useState(1);
  const [advancingId, setAdvancingId] = useState<string | null>(null);

  // The payments ledger is filtered here rather than at the API: it is already
  // loaded in full for the revenue figures, so a round trip per keystroke would
  // buy nothing.
  const [paymentSearch, setPaymentSearch] = useState('');

  /**
   * Which ledger row is showing its detail.
   *
   * One at a time. The ledger is scanned far more often than it is read, and
   * eight columns of references and notes is a wall of text -- so a row shows
   * what identifies it and opens for the rest.
   */
  const [openPayment, setOpenPayment] = useState<string | null>(null);

  /**
   * Whether the filter controls are showing, below sm.
   *
   * On a phone the filter panel filled the whole first screen, so the board it
   * filters began below the fold: the answer was hidden by the question. The
   * search box stays -- it is the one people reach for -- and the rest folds
   * behind a button that says how many filters are on, so a narrowed board is
   * never a mystery.
   */
  const [filtersOpen, setFiltersOpen] = useState(false);

  /**
   * How much every row shows.
   *
   * One switch for the whole list rather than a control per row: somebody
   * reconciling fifteen payments wants all fifteen thickened at once, and
   * somebody triaging the board wants none of them. Remembered, because it is
   * a working style rather than a per-visit decision.
   */
  const [fullDetail, setFullDetail] = useState(() => {
    try { return localStorage.getItem('gd_full_detail') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('gd_full_detail', fullDetail ? '1' : '0'); } catch { /* private mode */ }
  }, [fullDetail]);

  /**
   * The step just taken, and the offer to take it back.
   *
   * Advancing an order is one click on a table row, and the row under the
   * pointer is not always the row that was meant. This is where that mistake
   * gets caught — within a second or two, before anybody has acted on it.
   */
  const [undoOffer, setUndoOffer] = useState<
    { orderId: string; trackingCode: string; from: OrderStatus; to: OrderStatus } | null
  >(null);
  const [undoing, setUndoing] = useState(false);

  /**
   * The guided tour: one card per section this role can open.
   *
   * Each step switches the console to its section before it shows, so what the
   * card describes is really on screen behind it. It points at the section's
   * sidebar button; below lg the sidebar is not drawn, so the header's
   * section-name button (which is the menu there) is the fallback.
   */
  const [tourOpen, setTourOpen] = useState(false);

  /**
   * What each section is for, in a sentence or two. Said twice — once by the
   * tour as it visits the section, once on the Guided tour page as a list —
   * so it is written once, here.
   */
  const sectionGuide = useMemo(() => {
    // What the board entry says a row is for depends on what this role can do
    // with one. Telling finance to assign a rider would send them looking for
    // a button they are not shown.
    const boardBody = canWriteOrders
      ? canRecordPayment
        ? 'All parcels are listed here, with the most overdue first. Select a parcel to record its weight, assign a rider, record payment and dispatch it.'
        : 'All parcels are listed here, with the most overdue first. Select a parcel to record its weight, assign a rider and dispatch it.'
      : 'All parcels are listed here, with the most overdue first. Select a parcel to view its progress and to record payment once it has been received.';

    const copy: Record<Exclude<SubTab, 'guide'>, { title: string; body: string }> = {
      overview: {
        title: 'Overview',
        body: 'Begin each day here. “Needs attention” lists the parcels that require action. Select any status tile to open the dispatch board filtered to that stage.',
      },
      pipeline: { title: 'Dispatch board', body: boardBody },
      payments: {
        title: 'Payments',
        body: 'This section shows the day’s takings and any payments still outstanding. To record a payment, locate the MoMo transfer whose reference matches the parcel’s tracking code, then open that parcel and record it.',
      },
      fleet: {
        title: 'Fleet',
        body: 'View all riders, including who is available and who is currently carrying a parcel.',
      },
      pricing: {
        title: 'Pricing',
        body: 'Set the flat rate and the charge for each additional kilogram. Changes apply to parcels weighed after the update; parcels already billed are not affected.',
      },
      staff: {
        title: 'Staff accounts',
        body: 'Add staff members, assign their roles and reset passwords when required.',
      },
      account: {
        title: 'My account',
        body: 'Change your password and sign out of other devices.',
      },
    };

    // The Guided tour page is not a stop on its own tour.
    return visibleNavItems.flatMap(({ key, icon }) =>
      key === 'guide' ? [] : [{ key, icon, ...copy[key] }]
    );
  }, [visibleNavItems, canWriteOrders, canRecordPayment]);

  const tourSteps = useMemo<TourStep[]>(() => {
    return [
      {
        title: 'Welcome to the operations console',
        body: 'This console is used to manage every parcel from booking through to dispatch. Each parcel follows the same sequence: it is collected by a rider, weighed at the office, paid for, and placed on the bus.',
        // Also here so that a tour started from another section opens with the
        // overview behind it, not wherever somebody happened to be.
        before: () => goToSection('overview'),
      },
      ...sectionGuide.map(({ key, title, body }) => ({
        target: `[data-tour="nav-${key}"], [data-tour="nav-menu"]`,
        title,
        body,
        before: () => goToSection(key),
      })),
      {
        target: '[data-tour="refresh"]',
        title: 'Refresh',
        body: 'The console updates automatically while it is in use and pauses when left idle. If “Updates paused” appears, select Refresh or move the mouse to resume.',
      },
      {
        // Ends on its own page, so the last thing shown is where to find it.
        target: '[data-tour="nav-guide"], [data-tour="nav-menu"]',
        title: 'Guided tour',
        body: 'You can repeat this tour at any time from the Guided tour section.',
        before: () => goToSection('guide'),
      },
    ];
    // goToSection is a new function every render, but it only calls state
    // setters, which never change, so the one captured here stays correct.
    // Leaving it out is what keeps this list from being rebuilt each time a
    // step switches section.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectionGuide]);

  const startTour = useCallback(() => {
    // A parcel or a payment left open would sit on top of the sections the
    // tour is about to walk through.
    setSelectedOrderId(null);
    setOpenPayment(null);
    markTourSeen(TOUR_KEY);
    setTourOpen(true);
  }, []);

  // Finished or skipped, the tour hands the console back where a day starts
  // rather than on whichever section its last step happened to open.
  const closeTour = useCallback(() => {
    setTourOpen(false);
    setActiveSubTab('overview');
    setSectionMenuOpen(false);
  }, []);

  // Offered once per browser, a moment after the console appears so the first
  // thing a new member of staff sees is the console itself and not a card.
  useEffect(() => {
    if (tourSeen(TOUR_KEY)) return;
    const t = window.setTimeout(startTour, 700);
    return () => window.clearTimeout(t);
  }, [startTour]);

  // Helper fetch configurations with authentication header
  const getAuthHeaders = () => ({
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json',
  });

  // Load general stats
  const fetchStats = async () => {
    setLoadingStats(true);
    try {
      const [statsRes, ordersRes, paymentsRes] = await Promise.all([
        fetch('/api/stats', { headers: getAuthHeaders() }),
        fetch('/api/orders', { headers: getAuthHeaders() }),
        fetch('/api/payments', { headers: getAuthHeaders() })
      ]);

      if (statsRes.ok) {
        const data = await statsRes.json();
        setStats(data);
      }
      if (ordersRes.ok) {
        const oData = await ordersRes.json();
        setAllOrdersForStats(Array.isArray(oData?.orders) ? oData.orders : []);
      }
      if (paymentsRes.ok) {
        const pData = await paymentsRes.json();
        setAllPaymentsForStats(Array.isArray(pData?.payments) ? pData.payments : []);
      }
    } catch (err) {
      console.error('Failed to load stats', err);
    } finally {
      setLoadingStats(false);
    }
  };

  // Load filtered orders
  const fetchOrders = async () => {
    setLoadingOrders(true);
    try {
      let queryParams = new URLSearchParams();
      if (searchFilter) queryParams.append('search', searchFilter);
      if (statusFilter) queryParams.append('status', statusFilter);
      if (startDateFilter) queryParams.append('startDate', startDateFilter);
      if (endDateFilter) queryParams.append('endDate', endDateFilter);

      const res = await fetch(`/api/orders?${queryParams.toString()}`, { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        setOrders(Array.isArray(data?.orders) ? data.orders : []);
        setListTruncated(data?.truncated === true ? data.cap : null);
      }
    } catch (err) {
      console.error('Failed to load orders', err);
    } finally {
      setLoadingOrders(false);
    }
  };

  // Load payments
  const fetchPayments = async () => {
    setLoadingPayments(true);
    try {
      const res = await fetch('/api/payments', { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        setPayments(Array.isArray(data?.payments) ? data.payments : []);
        setListTruncated(data?.truncated === true ? data.cap : null);
      }
    } catch (err) {
      console.error('Failed to load payments', err);
    } finally {
      setLoadingPayments(false);
    }
  };

  useEffect(() => {
    if (activeSubTab === 'payments') fetchDayCash(cashDate);
    // Only the chosen day matters here; the tab change is handled where the
    // ledger itself is loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cashDate]);

  const fetchDayCash = async (date?: string) => {
    try {
      const res = await fetch(`/api/payments/day?date=${encodeURIComponent(date ?? cashDate)}`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) setDayCash(await res.json());
    } catch (err) {
      // A failed reconciliation panel must not take the ledger down with it.
      console.error('Failed to load the day\'s cash', err);
    }
  };

  // Load pricing config
  const fetchPricing = async () => {
    setLoadingPricing(true);
    try {
      const res = await fetch('/api/pricing', { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        setPricing(data);
        setBaseRateInput((data.baseAmount / 100).toString());
        setIncludedKgInput(String(data.includedKg));
        setPerExtraKgInput((data.perExtraKgAmount / 100).toString());
      }
    } catch (err) {
      console.error('Failed to load pricing', err);
    } finally {
      setLoadingPricing(false);
    }
  };

  // The roster, for the courier picker in the drawer. Cheap and small, so it
  // loads once rather than every time a drawer opens.
  const fetchFleet = async () => {
    if (!canSeeRiders) return;
    try {
      const res = await fetch('/api/riders', { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        setFleet(Array.isArray(data?.riders) ? data.riders : []);
      }
    } catch (err) {
      // A missing roster costs the picker, not the board.
      console.error('Failed to load the fleet', err);
    }
  };

  // Sync data loaders based on active views
  useEffect(() => {
    fetchStats();
    fetchPricing();
    fetchFleet();
  }, []);

  useEffect(() => {
    if (activeSubTab === 'overview') {
      fetchStats();
    } else if (activeSubTab === 'pipeline') {
      fetchOrders();
    } else if (activeSubTab === 'payments') {
      fetchDayCash();
      fetchPayments();
    } else if (activeSubTab === 'pricing') {
      fetchPricing();
    }
  }, [activeSubTab, searchFilter, statusFilter, startDateFilter, endDateFilter]);

  // Silent background refresh, every 30s -- but only while the tab is visible
  // and somebody has touched the console in the last five minutes. A tab left
  // open on the office PC used to keep the server and the database awake all
  // night; useLiveRefresh has the reasoning. It also refreshes at once when
  // somebody comes back, so a paused board is never acted on stale.
  //
  // The board read is what runs the clock-driven automation rules (see
  // routes/orders.ts), so fetchOrders stays in here whichever tab is showing.
  const { paused: liveRefreshPaused } = useLiveRefresh(() => {
    fetchStats();
    fetchOrders();
    if (activeSubTab === 'payments') {
      fetchPayments();
    }
  });

  // Load Order Details Drawer on selection
  useEffect(() => {
    // Notices belong to the order that produced them, not to the drawer.
    setWeighNotice('');
    setRiderNotice('');
    setBusNotice('');
    setScaleWeight('');

    if (selectedOrderId) {
      loadOrderDetails(selectedOrderId);
    } else {
      setSelectedOrderDetails(null);
    }
  }, [selectedOrderId]);

  const loadOrderDetails = async (id: string) => {
    setLoadingOrderDetails(true);
    try {
      const res = await fetch(`/api/orders/${id}`, { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        // Checked rather than trusted: every read of this object assumes an
        // order is present, so a 200 carrying anything else takes the whole
        // console down with it rather than failing to open one drawer.
        if (!data?.order) {
          console.error('[orders] detail response had no order', data);
          setSelectedOrderId(null);
          alert('That order could not be loaded. Refresh and try again.');
          return;
        }
        setSelectedOrderDetails({
          order: data.order,
          history: Array.isArray(data.history) ? data.history : [],
          payments: Array.isArray(data.payments) ? data.payments : [],
        });
        // Pre-populate cash mark amount with actual pricing
        setPaymentAmount((data.order.priceAmount / 100).toString());
      }
    } catch (err) {
      console.error('Failed to load order detail', err);
    } finally {
      setLoadingOrderDetails(false);
    }
  };

  // Trigger Order Status Change
  const handleUpdateStatus = async (newStatus: OrderStatus) => {
    if (!selectedOrderId) return;
    setSubmittingStatus(true);
    try {
      const res = await fetch(`/api/orders/${selectedOrderId}/status`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          status: newStatus,
          note: statusNote.trim() || undefined
        })
      });

      if (!res.ok) throw new Error('Failed to update order status');
      
      const cameFrom = selectedOrderDetails?.order.status;
      if (cameFrom && selectedOrderDetails) {
        setUndoOffer({
          orderId: selectedOrderId,
          trackingCode: selectedOrderDetails.order.trackingCode,
          from: cameFrom,
          to: newStatus,
        });
      }

      setStatusNote('');
      // Reload order details & trigger pipeline/stats refetches
      await loadOrderDetails(selectedOrderId);
      fetchOrders();
      fetchStats();
    } catch (err: any) {
      alert(err.message || 'Error occurred while changing status.');
    } finally {
      setSubmittingStatus(false);
    }
  };

  // Advance a single order to its next pipeline status directly from the table row
  const advanceOrderStatus = async (order: Order) => {
    const next = advanceStatus(order.status);
    if (!next) return;
    setAdvancingId(order.id);
    try {
      const res = await fetch(`/api/orders/${order.id}/status`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ status: next }),
      });
      if (!res.ok) throw new Error('Failed to advance order status');
      setUndoOffer({
        orderId: order.id,
        trackingCode: order.trackingCode,
        from: order.status,
        to: next,
      });
      fetchOrders();
      fetchStats();
    } catch (err: any) {
      alert(err.message || 'Error advancing status.');
    } finally {
      setAdvancingId(null);
    }
  };

  /**
   * Take back the last status change on an order.
   *
   * The server owns the rules — the window, what counts as undoable, and every
   * side effect that has to come back with the status. This only asks, and
   * repeats what it says when it refuses.
   */
  const undoLastChange = async (orderId: string) => {
    setUndoing(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/undo`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not undo that change.');

      setUndoOffer(null);
      if (selectedOrderId === orderId) await loadOrderDetails(orderId);
      fetchOrders();
      fetchStats();
      if (activeSubTab === 'payments') fetchPayments();
    } catch (err: any) {
      alert(err.message || 'Could not undo that change.');
    } finally {
      setUndoing(false);
    }
  };

  // The offer is about the step just taken, so it does not outlive the moment
  // it was made in.
  useEffect(() => {
    if (!undoOffer) return;
    const t = setTimeout(() => setUndoOffer(null), 15_000);
    return () => clearTimeout(t);
  }, [undoOffer]);

  /**
   * Whether the drawer should offer an undo, decided by the same function the
   * server refuses with — so the button cannot appear for a change the API
   * would decline to reverse, and the reason shown is the reason it would give.
   */
  const drawerUndo = useMemo(() => {
    if (!selectedOrderDetails) return null;
    return checkUndo(
      selectedOrderDetails.history,
      selectedOrderDetails.order.status,
      AUTOMATION_ACTOR
    );
  }, [selectedOrderDetails]);

  /**
   * The board, in the order the work actually wants doing.
   *
   * Newest-first is how a database returns rows, not how a day runs: it put a
   * parcel booked ten minutes ago above one whose collection slot passed two
   * days back. So live parcels come first, most overdue at the top, then the
   * ones still ahead of their slot in the order they fall due, and finished
   * work last.
   */
  const boardOrders = useMemo(() => {
    // Finished = it is on a bus, or it never went. Both are the end of our part.
    const finished = (o: Order) => o.status === 'dispatched' || o.status === 'cancelled';
    const due = (o: Order) => new Date(o.scheduledPickupAt).getTime();
    const now = Date.now();

    return [...orders].sort((a, b) => {
      if (finished(a) !== finished(b)) return finished(a) ? 1 : -1;
      if (finished(a)) return due(b) - due(a);

      const aLate = due(a) < now;
      const bLate = due(b) < now;
      if (aLate !== bLate) return aLate ? -1 : 1;
      // Overdue: worst first. Upcoming: soonest first.
      return aLate ? due(a) - due(b) : due(a) - due(b);
    });
  }, [orders]);

  /** Initials for the courier chip. Two letters is all the room there is. */
  const initials = (name?: string) =>
    (name || '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0])
      .join('')
      .toUpperCase() || '?';

  // Reset pagination when the underlying lists change
  useEffect(() => { setPipelinePage(1); }, [searchFilter, statusFilter, startDateFilter, endDateFilter]);
  useEffect(() => { setPaymentsPage(1); }, [payments.length, paymentSearch]);

  /**
   * The ledger, narrowed by the search box.
   *
   * Matches on everything printed in a row — code, sender, phone, the note —
   * because reconciling a transfer usually starts from whichever of those the
   * customer quoted down the phone, and finance should not have to know which
   * column it lives in.
   *
   * The tracking code IS the payment reference: it is what the payer types
   * into MoMo, so searching the reference off a MoMo message finds the row.
   * `providerReference` is still searched because rows recorded before that
   * rule carry a hand-typed transaction ID, and a provider webhook will fill
   * it again one day.
   */
  const filteredPayments = useMemo(() => {
    const q = paymentSearch.trim().toLowerCase();
    if (!q) return payments;
    return payments.filter((p) =>
      [p.trackingCode, p.senderName, p.senderPhone, p.providerReference, p.note, p.provider, p.status]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q))
    );
  }, [payments, paymentSearch]);

  // Record Manual Payment / Mark as Paid
  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrderId) return;
    setSubmittingPayment(true);
    try {
      const amtPesewas = Math.round(Number(paymentAmount) * 100);
      if (isNaN(amtPesewas) || amtPesewas <= 0) {
        throw new Error('Please enter a valid monetary payment amount.');
      }

      const res = await fetch(`/api/orders/${selectedOrderId}/pay`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          amount: amtPesewas,
          note: paymentNote.trim() || undefined
        })
      });

      if (!res.ok) throw new Error('Failed to log payment transaction.');

      setPaymentNote('');
      await loadOrderDetails(selectedOrderId);
      fetchOrders();
      fetchStats();
    } catch (err: any) {
      alert(err.message || 'Error occurred recording payment.');
    } finally {
      setSubmittingPayment(false);
    }
  };

  /**
   * Record the scale weight, which is what fixes the price.
   *
   * Until this happens an order carries the estimate the booking form quoted
   * from a weight the customer guessed. The server re-prices against the live
   * rule, writes the change to the timeline, and texts the sender — but only
   * when the figure actually moved. "Your price is unchanged" is a message
   * nobody needs and everybody pays for.
   */
  const handleWeigh = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrderId) return;

    const weight = Number(scaleWeight);
    if (!Number.isFinite(weight) || weight <= 0) {
      alert('Enter the weight from the scale.');
      return;
    }

    setSubmittingWeight(true);
    setWeighNotice('');
    try {
      const res = await fetch(`/api/bookings/parcels/${selectedOrderId}/weight`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ actualWeightKg: weight }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'That weight could not be saved.');

      const currency = data?.order?.currency ?? 'GHS';
      const payer = data?.order?.payer === 'recipient' ? 'The recipient' : 'The sender';
      setWeighNotice(
        data?.changed
          ? `Price ${formatAmount(data.previousAmount, currency)} to ${formatAmount(data.order.priceAmount, currency)}. ${payer} has been sent the bill.`
          : `${payer} has been sent the bill for ${formatAmount(data?.order?.priceAmount ?? 0, currency)}.`
      );
      setScaleWeight('');
      await loadOrderDetails(selectedOrderId);
      fetchOrders();
      fetchStats();
    } catch (err: any) {
      alert(err.message || 'That weight could not be saved.');
    } finally {
      setSubmittingWeight(false);
    }
  };

  /**
   * Hand the parcel to somebody else, or drop it back into the queue.
   *
   * The assigner only ever gives work to a free rider, which cannot help when
   * a bike breaks down halfway. Passing an empty choice unassigns, and the
   * automation picks the parcel up again on its next pass.
   */
  const handleReassign = async (riderId: string) => {
    if (!selectedOrderId) return;
    setSubmittingRider(true);
    setRiderNotice('');
    try {
      const res = await fetch(`/api/orders/${selectedOrderId}/rider`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ riderId: riderId || null }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'The courier could not be changed.');

      // The one outcome that needs a human afterwards: the customer is holding
      // a text naming somebody who is no longer coming, and the duplicate guard
      // means no second text can correct it.
      setRiderNotice(
        data?.customerToldPreviousRider
          ? `Changed — but the sender was already texted that ${data.previousRiderName ?? 'the previous courier'} was coming. Ring them.`
          : riderId
            ? 'Courier changed, and the sender has been texted.'
            : 'Back in the queue for the next free rider.'
      );
      await loadOrderDetails(selectedOrderId);
      fetchOrders();
      fetchFleet();
    } catch (err: any) {
      alert(err.message || 'The courier could not be changed.');
    } finally {
      setSubmittingRider(false);
    }
  };

  /**
   * Put it on the bus, and finish with it. The last status change a parcel
   * gets from us.
   */
  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrderId) return;

    setSubmittingBus(true);
    setBusNotice('');
    try {
      const res = await fetch(`/api/orders/${selectedOrderId}/dispatch`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'That could not be recorded.');

      // Which messages actually went. A number we cannot text is not a failed
      // dispatch, but it is something to know while the parcel is still here.
      const missed = [
        data?.textedSender ? null : 'the sender',
        data?.textedRecipient ? null : 'the recipient',
      ].filter(Boolean);

      setBusNotice(
        missed.length === 0
          ? 'On the bus. Both ends have been texted.'
          : `On the bus, but we could not text ${missed.join(' or ')} — no usable number on file. Ring them.`
      );
      await loadOrderDetails(selectedOrderId);
      fetchOrders();
      fetchStats();
      fetchFleet();
    } catch (err: any) {
      alert(err.message || 'That could not be recorded.');
    } finally {
      setSubmittingBus(false);
    }
  };

  // Update dynamic Pricing Config
  const handleUpdatePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingPricing(true);
    setPricingSuccessMsg('');
    try {
      const baseAmount = Math.round(Number(baseRateInput) * 100);
      const includedKg = Math.round(Number(includedKgInput));
      const perExtraKgAmount = Math.round(Number(perExtraKgInput) * 100);

      if (![baseAmount, includedKg, perExtraKgAmount].every((n) => Number.isFinite(n) && n >= 0)) {
        throw new Error('Every value must be a non-negative number.');
      }
      if (includedKg < 1) {
        throw new Error('The included weight must be at least 1kg.');
      }

      const res = await fetch('/api/pricing', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ baseAmount, includedKg, perExtraKgAmount })
      });

      if (!res.ok) throw new Error('Failed to modify database pricing config.');
      
      const data = await res.json();
      setPricing(data.pricing);
      setPricingSuccessMsg('Pricing saved.');
      setTimeout(() => setPricingSuccessMsg(''), 5000);
    } catch (err: any) {
      alert(err.message || 'Error configuring pricing.');
    } finally {
      setSubmittingPricing(false);
    }
  };

  // Move Order Status to next step sequentially
  const getStatusLabel = (s: OrderStatus) => {
    return STATUS_ORDER.find(item => item.key === s)?.label || s;
  };

  /**
   * The collection slot, said the way a dispatcher would: "Today 9:00am".
   *
   * A bare date is the one thing a board like this must not print — the whole
   * job is knowing what is due now, and "18/08/2026 09:00" makes the reader do
   * the arithmetic on every row.
   */
  const formatPickup = (iso: string) => {
    const at = new Date(iso);
    const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();

    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const days = Math.floor((at.getTime() - midnight.getTime()) / 86_400_000);

    if (days === 0) return `Today ${time}`;
    if (days === 1) return `Tomorrow ${time}`;
    if (days === -1) return `Yesterday ${time}`;
    return `${at.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
  };

  /**
   * The collection slot as a dispatcher would say it out loud.
   *
   * An overdue parcel says how overdue -- "2 days late" -- because that is the
   * fact being acted on. A date and a time is what a database knows; it makes
   * the reader work out the answer on every row.
   */
  const formatDue = (order: Order) => {
    const at = new Date(order.scheduledPickupAt);
    const time = at
      .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      .toLowerCase()
      .replace(' ', '');

    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const days = Math.floor((at.getTime() - midnight.getTime()) / 86_400_000);
    const settled = order.status === 'dispatched' || order.status === 'cancelled';

    if (settled) {
      if (days === 0) return `Today ${time}`;
      if (days === -1) return `Yesterday`;
      return at.toLocaleDateString([], { day: 'numeric', month: 'short' });
    }

    if (days <= -2) return `${Math.abs(days)} days late`;
    if (days === -1) return 'Yesterday';
    if (days === 0) return at.getTime() < Date.now() ? `Late, ${time}` : `Today ${time}`;
    if (days === 1) return `Tomorrow ${time}`;
    if (days < 7) return `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
    return at.toLocaleDateString([], { day: 'numeric', month: 'short' });
  };

  /** Short date for the line that says when the booking came in. */
  const formatBooked = (iso: string) =>
    new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });

  /**
   * A collection whose slot has passed while the parcel is still sitting here.
   * Nothing about the status says this — an order can be perfectly "confirmed"
   * and two days late.
   */
  const isLateForPickup = (order: Order) =>
    new Date(order.scheduledPickupAt).getTime() < Date.now() &&
    ['requested', 'confirmed', 'queued'].includes(order.status);

  /** "3d", "6h", "45m" — how long something has been sitting. */
  const formatAge = (iso: string) => {
    const mins = Math.max(0, (Date.now() - new Date(iso).getTime()) / 60000);
    if (mins < 60) return `${Math.floor(mins)}m`;
    if (mins < 60 * 24) return `${Math.floor(mins / 60)}h`;
    return `${Math.floor(mins / (60 * 24))}d`;
  };

  /**
   * Everything the overview shows beyond the raw status counts, derived from
   * the orders and payments already loaded — no extra endpoint.
   *
   * `updatedAt` is the last time an order changed at all, which for a stalled
   * order is when it entered its current status. That is what "sitting for 3d"
   * means here; it is not a per-status clock.
   */
  const overview = useMemo(() => {
    const hoursSince = (iso: string) => (Date.now() - new Date(iso).getTime()) / 3_600_000;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const isToday = (iso?: string) => !!iso && new Date(iso) >= startOfToday;

    // Orders that need a human to do something. One reason per order — the
    // first that matches, most urgent first.
    const attention = allOrdersForStats
      .filter((o) => o.status !== 'dispatched' && o.status !== 'cancelled')
      .map((o) => {
        const idle = hoursSince(o.updatedAt || o.createdAt);
        let reason: string | null = null;
        // A parcel weighed and billed that nobody has paid for is the one
        // that goes nowhere at all -- it cannot even be given to a rider.
        if (o.status === 'at_office' && o.paymentStatus !== 'paid' && idle >= 4) reason = 'Billed, not paid';
        else if (o.status === 'requested' && idle >= 2) reason = 'Not yet confirmed';
        else if (o.status === 'queued' && !riderLegOf(o).name) reason = 'No rider assigned';
        else if (o.status === 'paid' && idle >= 4) reason = 'Paid, still not on a bus';
        else if ((o.status === 'picked_up' || o.status === 'to_station') && idle >= 24) reason = 'On the road over a day';
        return reason ? { order: o, reason, idle } : null;
      })
      .filter((x): x is { order: Order; reason: string; idle: number } => x !== null)
      .sort((a, b) => b.idle - a.idle);

    // Money owed on orders that are still live. Cancelled orders are not debt.
    const unpaid = allOrdersForStats.filter(
      (o) => o.paymentStatus === 'pending' && o.status !== 'cancelled'
    );
    const outstanding = unpaid.reduce((sum, o) => sum + o.priceAmount, 0);

    // Who is carrying what right now.
    const carrying = new Map<string, number>();
    for (const o of allOrdersForStats) {
      // Hoisted, for two reasons. riderLegOf builds a fresh object on every
      // call, so the guard below cannot narrow the calls that follow it --
      // TypeScript has no way to know it is the same name. And four calls per
      // order is three more than this loop needs.
      const name = riderLegOf(o).name;
      if (!name) continue;
      if (o.status === 'queued' || o.status === 'picked_up' || o.status === 'to_station') {
        carrying.set(name, (carrying.get(name) ?? 0) + 1);
      }
    }
    const riders = [...carrying.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    return {
      attention,
      outstanding,
      unpaidCount: unpaid.length,
      today: {
        booked: allOrdersForStats.filter((o) => isToday(o.createdAt)).length,
        delivered: allOrdersForStats.filter((o) => o.status === 'dispatched' && isToday(o.updatedAt)).length,
        cancelled: allOrdersForStats.filter((o) => o.status === 'cancelled' && isToday(o.updatedAt)).length,
      },
      riders,
    };
  }, [allOrdersForStats]);

  return (
    <div className="w-full min-h-screen bg-[var(--wp-bg)] relative text-[#e4e4e7]" id="admin_dashboard_container">
      
      {/* Sidebar on desktop, section menu on mobile */}
      <div className="flex min-h-screen">

        {/* Desktop sidebar. Hidden below lg — phones use the header menu instead
            of a full-width nav block stacked above the content. */}
        <aside
          className={`hidden lg:flex shrink-0 border-r border-slate-200 bg-white sticky top-0 h-[100dvh] flex-col justify-between overflow-y-auto overflow-x-hidden transition-[width] duration-200 ease-out ${railed ? 'w-[76px] px-3 py-5' : 'w-72 p-5'}`}
        >
          {/* Top Section */}
          <div className="space-y-6">

            {/* Branding, and the control that collapses this sidebar. */}
            <div className={`flex items-center gap-3 pb-4 border-b border-slate-200 ${railed ? 'flex-col' : ''}`}>
              <div className="h-10 w-10 rounded-xl bg-red-50 border border-red-200 flex items-center justify-center text-red-600 shrink-0">
                <Truck className="h-5 w-5" />
              </div>
              {!railed && (
                <div className="min-w-0 flex-1">
                  <h2 className="text-base font-semibold text-slate-900 tracking-tight leading-none truncate">GO DISPATCH</h2>
                  <span className="text-xs font-medium text-slate-500 mt-1 block">Operations console</span>
                </div>
              )}
              <Tooltip placement="right" label={railed ? 'Expand the sidebar' : 'Collapse the sidebar to icons. Remembered next time.'}>
                <button
                  onClick={() => setRailed((v) => !v)}
                  aria-label={railed ? 'Expand sidebar' : 'Collapse sidebar'}
                  aria-pressed={railed}
                  className="h-11 w-11 shrink-0 flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  {railed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
                </button>
              </Tooltip>
            </div>

            {/* Section navigation */}
            <nav className="space-y-1">

              {visibleNavItems.map(({ key, label, icon: Icon }) => {
                const active = activeSubTab === key;
                return (
                  <button
                    key={key}
                    onClick={() => goToSection(key)}
                    aria-current={active ? 'page' : undefined}
                    data-tour={`nav-${key}`}
                    title={railed ? label : undefined}
                    data-active={active}
                    className={`gd-nav-item w-full min-h-11 flex items-center gap-3 rounded-xl text-sm font-medium transition-colors duration-200 cursor-pointer ${railed ? 'justify-center px-0' : 'justify-between px-3'} py-2.5 ${
                      active
                        ? 'bg-red-50 text-red-700'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    {/* One marker per item, but only the active one has height,
                        so switching sections reads as a bar growing where you
                        clicked rather than two bars blinking. */}
                    <span className="gd-nav-mark" aria-hidden="true" />
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className={`h-5 w-5 shrink-0 ${active ? 'text-red-600' : 'text-slate-400'}`} />
                      {!railed && <span className="truncate">{label}</span>}
                    </span>
                    {!railed && key === 'pipeline' && allOrdersForStats.length > 0 && (
                      <span className="text-xs tabular-nums bg-slate-100 border border-slate-200 text-slate-600 px-2 py-0.5 rounded-md font-medium">
                        {allOrdersForStats.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {!railed && (
            <div className="pt-4 border-t border-slate-200 text-xs text-slate-400">
              GO DISPATCH
            </div>
          )}
        </aside>

        {/* Right main area panel */}
        <div className="flex-1 min-w-0 flex flex-col">
          
          {/* Top Panel Bar */}
          <header className="border-b border-slate-200 bg-white/95 backdrop-blur-sm px-4 sm:px-6 py-3 sticky top-0 z-30">
            <div className="flex items-center justify-between gap-3">
              {/* Below lg the section name is the menu button; at lg the sidebar
                  owns navigation and this is a plain heading. */}
              <div className="min-w-0 flex-1">
                <button
                  onClick={() => setSectionMenuOpen((open) => !open)}
                  aria-expanded={sectionMenuOpen}
                  aria-haspopup="menu"
                  data-tour="nav-menu"
                  className="lg:hidden w-full min-h-11 flex items-center gap-2 -ml-2 px-2 py-1.5 rounded-xl text-left hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <span className="min-w-0">
                    <span className="block text-xs text-slate-500">GO DISPATCH</span>
                    <span className="block text-lg font-semibold text-slate-900 tracking-tight truncate">
                      {activeNavItem?.title}
                    </span>
                  </span>
                  <ChevronDown
                    className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${sectionMenuOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                <h1 className="hidden lg:block text-xl font-semibold text-slate-900 tracking-tight truncate">
                  {activeNavItem?.title}
                  {activeSubTab === 'pipeline' && statusFilter && (
                    <span className="ml-2 text-base font-medium text-red-600">
                      {getStatusLabel(statusFilter as OrderStatus)}
                    </span>
                  )}
                </h1>
              </div>

              {/* Quick actions + account */}
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                {/* Said quietly, and only while it is true. It clears itself the
                    moment anyone touches the console, so in practice it is
                    read by somebody looking at a screen they have not used
                    for a while -- who needs to know the board is not live. */}
                {canWriteOrders && (
                  <button
                    onClick={() => setCounterOpen(true)}
                    className="btn-aurora min-h-11 min-w-11 px-3 rounded-xl text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    <span className="hidden sm:inline">New booking</span>
                  </button>
                )}

                {liveRefreshPaused && (
                  <span className="hidden sm:inline text-xs text-slate-400 whitespace-nowrap" role="status">
                    Updates paused
                  </span>
                )}

                <Tooltip placement="bottom" label="Reload orders, payments and figures now. They also refresh on their own every 30 seconds while the console is in use, and pause when it is left alone.">
                  <button
                    onClick={() => {
                      fetchStats();
                      fetchOrders();
                      fetchPayments();
                    }}
                    data-tour="refresh"
                    className="min-h-11 min-w-11 px-3 rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 text-sm font-medium transition-colors flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Clock className="h-4 w-4" />
                    <span className="hidden sm:inline">Refresh</span>
                  </button>
                </Tooltip>

                {/* View live customer site */}
                <Tooltip placement="bottom" label="Open the customer site — what a sender sees when they book.">
                  {/* A real link, not a router one: the customer site is a
                      different bundle now, so this has to be a page load. */}
                  <a
                    href="/"
                    className="hidden md:flex min-h-11 items-center gap-2 px-3 rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 text-sm font-medium transition-colors cursor-pointer"
                  >
                    <ExternalLink className="h-4 w-4" />
                    <span>View site</span>
                  </a>
                </Tooltip>

                {/* Signed-in user identity */}
                <div className="flex items-center gap-2 pl-1">
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-red-100 border border-red-200 text-red-700 text-sm font-semibold shrink-0">
                    {userInitials}
                  </div>
                  <div className="hidden xl:block leading-tight">
                    <span className="block text-sm font-medium text-slate-900 max-w-[160px] truncate">{user?.name || 'Administrator'}</span>
                    <span className="block text-xs text-slate-500 max-w-[160px] truncate">{user?.email}</span>
                  </div>
                </div>

                {/* Logout */}
                <Tooltip placement="bottom" label="Sign out of the console on this device.">
                  <button
                    onClick={onLogout}
                    aria-label="Sign out"
                    className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer"
                  >
                    <LogOut className="h-5 w-5" />
                  </button>
                </Tooltip>
              </div>
            </div>

            {/* Mobile section menu — the dropdown that replaces the stacked
                sidebar. Only rendered below lg. */}
            {sectionMenuOpen && (
              <nav className="lg:hidden mt-2 pb-1 space-y-1 animate-in fade-in slide-in-from-top-1 duration-150">
                {visibleNavItems.map(({ key, label, icon: Icon }) => {
                  const active = activeSubTab === key;
                  return (
                    <button
                      key={key}
                      onClick={() => goToSection(key)}
                      aria-current={active ? 'page' : undefined}
                      data-active={active}
                      className={`gd-nav-item w-full min-h-12 flex items-center justify-between gap-3 px-3 rounded-xl text-base font-medium transition-colors duration-200 cursor-pointer ${
                        active
                          ? 'bg-red-50 text-red-700'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="gd-nav-mark" aria-hidden="true" />
                      <span className="flex items-center gap-3">
                        <Icon className={`h-5 w-5 shrink-0 ${active ? 'text-red-600' : 'text-slate-400'}`} />
                        <span>{label}</span>
                      </span>
                      {key === 'pipeline' && allOrdersForStats.length > 0 && (
                        <span className="text-sm tabular-nums bg-slate-100 border border-slate-200 text-slate-600 px-2 py-0.5 rounded-md font-medium">
                          {allOrdersForStats.length}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            )}
          </header>

          {/* Core scrollable canvas workspace */}
          <div key={activeSubTab} className="gd-enter p-4 sm:p-6 lg:p-8 space-y-6 lg:space-y-8 flex-1">

      {/* ----------------- SUB TAB: OVERVIEW STATS ----------------- */}
      {activeSubTab === 'overview' && (
        <div className="space-y-8" id="dash_subtab_overview">
          {loadingStats ? (
            <div className="flex py-12 justify-center"><Loader2 className="h-8 w-8 text-red-600 animate-spin" /></div>
          ) : (
            <>
              {/* Needs attention — first, because it is the only block on this
                  screen that asks the reader to do something. Everything below
                  is a readout; this is a queue. */}
              <div className="gd-panel">
                <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
                  <h2 className="text-base font-medium text-slate-900">Needs attention</h2>
                  {overview.attention.length > 0 && (
                    <span className="rounded-lg bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 text-sm font-semibold text-amber-700 tabular-nums">
                      {overview.attention.length}
                    </span>
                  )}
                </div>

                {overview.attention.length === 0 ? (
                  <div className="px-5 py-8 text-center">
                    <CheckCircle className="h-8 w-8 text-emerald-500 mx-auto mb-2" />
                    <p className="text-sm font-medium text-slate-700">Nothing is stuck</p>
                    <p className="text-sm text-slate-500 mt-0.5">
                      No unpaid, unconfirmed or unassigned orders waiting.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-200">
                    {overview.attention.slice(0, 6).map(({ order, reason }) => (
                      <li key={order.id}>
                        <button
                          onClick={() => setSelectedOrderId(order.id)}
                          className="w-full min-h-14 flex items-center justify-between gap-3 px-5 py-3 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                        >
                          <span className="min-w-0">
                            <span className="font-mono text-sm font-semibold text-slate-900 block">
                              {order.trackingCode}
                            </span>
                            <span className="text-sm text-slate-500 truncate block">{reason}</span>
                          </span>
                          <span className="shrink-0 flex items-center gap-2">
                            <span className="text-sm font-medium text-amber-700 tabular-nums">
                              {formatAge(order.updatedAt || order.createdAt)}
                            </span>
                            <ChevronRight className="h-4 w-4 text-slate-400" />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {overview.attention.length > 6 && (
                  <button
                    onClick={() => goToSection('pipeline')}
                    className="w-full min-h-12 border-t border-slate-200 text-sm font-medium text-red-700 hover:bg-red-50 transition-colors cursor-pointer rounded-b-2xl"
                  >
                    View all {overview.attention.length} on the dispatch board
                  </button>
                )}
              </div>

              {/* The day so far, money owed, and who is out. Outstanding is
                  money, so it follows the same revenue gate as the cards. */}
              <div className={`grid grid-cols-1 gap-4 ${canSeeRevenue ? 'lg:grid-cols-3' : 'lg:grid-cols-2'}`}>

                <div className="gd-panel p-5">
                  <h3 className="text-sm font-medium text-slate-500">Today</h3>
                  <dl className="mt-3 space-y-2">
                    {([
                      ['Booked', overview.today.booked],
                      ['On the bus', overview.today.delivered],
                      ['Cancelled', overview.today.cancelled],
                    ] as const).map(([label, value]) => (
                      <div key={label} className="flex items-baseline justify-between">
                        <dt className="text-base text-slate-600">{label}</dt>
                        <dd className="text-xl font-medium text-slate-900 tabular-nums">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>

                {canSeeRevenue && (
                  <div className="gd-panel p-5">
                    <h3 className="text-sm font-medium text-slate-500">Outstanding</h3>
                    <p key={overview.outstanding} className="gd-tick mt-3 text-3xl font-medium text-slate-900 tabular-nums tracking-tight">
                      GHS {(overview.outstanding / 100).toFixed(2)}
                    </p>
                    <p className="mt-1.5 text-sm text-slate-500">
                      {overview.unpaidCount === 0
                        ? 'Everything live is paid for'
                        : `Across ${overview.unpaidCount} unpaid order${overview.unpaidCount === 1 ? '' : 's'}`}
                    </p>
                  </div>
                )}

                <div className="gd-panel p-5">
                  <h3 className="text-sm font-medium text-slate-500">On the road</h3>
                  {overview.riders.length === 0 ? (
                    <p className="mt-3 text-base text-slate-500">No riders carrying parcels.</p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {overview.riders.map((r) => (
                        <li key={r.name} className="flex items-baseline justify-between gap-3">
                          <span className="flex items-center gap-2 min-w-0">
                            <Truck className="h-4 w-4 text-red-500 shrink-0" />
                            <span className="text-base text-slate-700 truncate">{r.name}</span>
                          </span>
                          <span className="text-base font-medium text-slate-900 tabular-nums shrink-0">
                            {r.count}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Revenue cards — omitted entirely for roles without revenue:read.
                  The server does not send the figures to them, so rendering the
                  cards would show GHS 0.00, which reads as "you earned nothing"
                  rather than "this is not yours to see". */}
              {canSeeRevenue && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">

                {/* Today */}
                <div className="gd-panel p-5">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-sm font-medium text-slate-500 block">Revenue today</span>
                      <span className="text-xl sm:text-2xl lg:text-3xl font-medium text-slate-900 mt-1 block tracking-tight tabular-nums">
                        GHS {((stats?.revenue?.today || 0) / 100).toFixed(2)}
                      </span>
                      <span className="text-xs text-emerald-600 font-medium mt-1.5 flex items-center gap-1">
                        Settled today
                      </span>
                    </div>
                  </div>
                </div>

                {/* Week */}
                <div className="gd-panel p-5">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-sm font-medium text-slate-500 block">Revenue this week</span>
                      <span className="text-xl sm:text-2xl lg:text-3xl font-medium text-slate-900 mt-1 block tracking-tight tabular-nums">
                        GHS {((stats?.revenue?.week || 0) / 100).toFixed(2)}
                      </span>
                      <span className="text-xs text-slate-500 font-medium mt-1.5 block">
                        Trailing 7 days
                      </span>
                    </div>
                  </div>
                </div>

                {/* Month */}
                <div className="gd-panel p-5">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-sm font-medium text-slate-500 block">Revenue this month</span>
                      <span className="text-xl sm:text-2xl lg:text-3xl font-medium text-slate-900 mt-1 block tracking-tight tabular-nums">
                        GHS {((stats?.revenue?.month || 0) / 100).toFixed(2)}
                      </span>
                      <span className="text-xs text-slate-500 font-medium mt-1.5 block">
                        Trailing 30 days
                      </span>
                    </div>
                  </div>
                </div>

                {/* All Time */}
                <div className="gd-panel p-5">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-sm font-medium text-slate-500 block">Collected all time</span>
                      <span className="text-xl sm:text-2xl lg:text-3xl font-medium text-slate-900 mt-1 block tracking-tight tabular-nums">
                        GHS {((stats?.revenue?.allTime || 0) / 100).toFixed(2)}
                      </span>
                      <span className="text-xs text-slate-500 font-medium mt-1.5 block">
                        Every settled payment
                      </span>
                    </div>
                  </div>
                </div>

              </div>
              )}

              {/* Dispatch pipeline — one card: distribution bar + clickable status segments */}
              {(() => {
                const rows = LIVE_STATUS_ORDER.map((s) => ({ ...s, count: stats?.counts[s.key] || 0 }));
                const total = rows.reduce((sum, s) => sum + s.count, 0);
                const active = rows.filter((s) => s.key !== 'dispatched' && s.key !== 'cancelled')
                                   .reduce((sum, s) => sum + s.count, 0);

                return (
                  <div className="gd-panel p-6">
                    {/* Header */}
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                      <div className="flex items-center gap-2">
                        <Layers className="h-4 w-4 text-red-600" />
                        <h2 className="text-sm font-medium text-slate-900">Dispatch pipeline</h2>
                      </div>
                      <div className="flex items-center gap-4 text-xs text-slate-500">
                        <span>
                          <span className="font-medium text-slate-900 tabular-nums">{active}</span> in flight
                        </span>
                        <span className="h-3 w-px bg-slate-200" />
                        <span>
                          <span className="font-medium text-slate-900 tabular-nums">{total}</span> total
                        </span>
                      </div>
                    </div>

                    {/* Proportional distribution bar */}
                    <div
                      className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-slate-100 mb-5"
                      role="img"
                      aria-label={`Order distribution: ${rows.map((s) => `${s.label} ${s.count}`).join(', ')}`}
                    >
                      {rows.map((s) =>
                        s.count > 0 ? (
                          <div
                            key={s.key}
                            className={`${s.dot} h-full`}
                            style={{ width: `${(s.count / (total || 1)) * 100}%` }}
                            title={`${s.label}: ${s.count}`}
                          />
                        ) : null
                      )}
                    </div>

                    {/* Clickable status segments */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-1">
                      {rows.map((s) => {
                        const isActive = statusFilter === s.key;
                        return (
                          <Tooltip
                            key={s.key}
                            label={`Open the dispatch board showing only ${s.label.toLowerCase()} orders`}
                          >
                          <button
                            id={`stat_queue_card_${s.key}`}
                            onClick={() => {
                              setStatusFilter(s.key);
                              setActiveSubTab('pipeline');
                            }}
                            className={`group rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer ${
                              isActive ? 'bg-red-50 ring-1 ring-red-200' : 'hover:bg-slate-50'
                            }`}
                          >
                            <span className="flex items-center gap-1.5">
                              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.dot}`} />
                              <span className="text-xs font-medium text-slate-500 truncate">{s.label}</span>
                            </span>
                            <span className="mt-1 block text-xl font-medium text-slate-900 tabular-nums group-hover:text-red-700 transition-colors">
                              {s.count}
                            </span>
                          </button>
                          </Tooltip>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

            </>
          )}
        </div>
      )}

      {/* ----------------- SUB TAB: DISPATCH PIPELINE ----------------- */}
      {activeSubTab === 'pipeline' && (
        <div className="space-y-6" id="dash_subtab_pipeline">
          
          {/* Filters Bar */}
          {(() => {
            const activeFilters = [statusFilter, startDateFilter].filter(Boolean).length;
            return (
          <div className="gd-panel p-3 sm:p-4 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-2.5 sm:gap-3 items-end">
            
            <div className="md:col-span-2">
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-400 mb-1.5">Search</label>
              <div className="relative">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                <input
                  id="filter_search"
                  type="text"
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder="Code, name or phone"
                  className="w-full min-h-12 rounded-2xl border border-slate-200/80 bg-white text-slate-900 pl-10 pr-4 text-sm outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100 transition-colors"
                />
              </div>
            </div>

            {/* Below sm these three fold away behind the button underneath. */}
            <div className={`${filtersOpen ? 'block' : 'hidden'} sm:block`}>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-400 mb-1.5">Status</label>
              <SelectModal
                id="filter_status"
                value={statusFilter}
                onChange={setStatusFilter}
                title="Filter by status"
                placeholder="All statuses"
                options={[
                  { value: '', label: 'All statuses' },
                  ...LIVE_STATUS_ORDER.map((s) => ({ value: s.key, label: s.label })),
                ]}
                className="w-full min-h-12 flex items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white px-3.5 text-left text-sm text-slate-900 hover:border-slate-300 focus:border-red-400 focus:ring-2 focus:ring-red-100 outline-none transition-colors cursor-pointer"
              />
            </div>

            <div className={`${filtersOpen ? 'block' : 'hidden'} sm:block`}>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-400 mb-1.5">Booked since</label>
              <DateModal
                id="filter_start_date"
                value={startDateFilter}
                onChange={setStartDateFilter}
                title="Show orders booked since"
              />
            </div>

            <button
              onClick={() => {
                setSearchFilter('');
                setStatusFilter('');
                setStartDateFilter('');
                setEndDateFilter('');
              }}
              className={`${filtersOpen ? 'block' : 'hidden'} sm:block w-full min-h-12 text-center rounded-2xl border border-slate-200/80 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium text-sm transition-colors cursor-pointer`}
            >
              Clear filters
            </button>

            {/* Phone only: the way in and out of the folded controls. */}
            <button
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              className="sm:hidden flex min-h-11 w-full items-center justify-center gap-2 text-sm font-medium text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
            >
              {filtersOpen ? 'Fewer filters' : 'More filters'}
              {activeFilters > 0 && (
                <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
                  {activeFilters} on
                </span>
              )}
              <ChevronDown className={`h-4 w-4 transition-transform ${filtersOpen ? 'rotate-180' : ''}`} />
            </button>
          </div>
            );
          })()}

          {/* Loader/Grid */}
          {loadingOrders ? (
            <div className="flex py-12 justify-center"><Loader2 className="h-8 w-8 text-red-600 animate-spin" /></div>
          ) : orders.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-slate-200 p-12 text-center text-slate-500 bg-white/60">
              <ClipboardList className="h-10 w-10 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-700">No dispatch orders match criteria</p>
              <p className="text-sm text-slate-500 mt-1">Try relaxing filters or search queries.</p>
            </div>
          ) : (
            (() => {
              const totalPages = Math.max(1, Math.ceil(boardOrders.length / PAGE_SIZE));
              const page = Math.min(pipelinePage, totalPages);
              const pageOrders = boardOrders.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
              return (
                <div className="space-y-3">

                  {/* One switch for the whole list. */}
                  <div className="flex items-center justify-between px-1">
                    <p className="text-sm text-slate-500">Most overdue first</p>
                    <button
                      onClick={() => setFullDetail((v) => !v)}
                      role="switch"
                      aria-checked={fullDetail}
                      className="flex items-center gap-2 min-h-11 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      Full detail
                      <span className={`relative h-6 w-10 rounded-full transition-colors ${fullDetail ? 'bg-red-600' : 'bg-slate-300'}`}>
                        <span className={`absolute top-1 h-4 w-4 rounded-full bg-white transition-all ${fullDetail ? 'left-5' : 'left-1'}`} />
                      </span>
                    </button>
                  </div>

                  {/* One list at every width. The courier rides on every row --
                      "who has this" is the question a ringing phone usually
                      asks -- and a parcel nobody is carrying says so in red,
                      because that is a gap in the plan rather than a state. */}
                  <div className="gd-panel overflow-hidden">
                    {pageOrders.map((order, i) => {
                      const theme = STATUS_ORDER.find((x) => x.key === order.status) || STATUS_ORDER[0];
                      const late = isLateForPickup(order);
                      const settled = order.status === 'dispatched' || order.status === 'cancelled';
                      const unassigned = !riderLegOf(order).name && !settled;

                      return (
                        <button
                          key={order.id}
                          onClick={() => setSelectedOrderId(order.id)}
                          // Capped at 8 so a full page never takes longer than
                          // a beat to settle.
                          style={{ animationDelay: `${Math.min(i, 8) * 28}ms` }}
                          className={`gd-row gd-row-in w-full px-4 sm:px-5 py-3 text-left ${
                            i > 0 ? 'border-t border-slate-100' : ''
                          }`}
                        >
                          {/* A phone reads this top-to-bottom: when, then what,
                              then who. A laptop reads it left-to-right. Same
                              markup, because two markups drift. */}
                          <span className="flex items-start gap-3">
                            {/* Who is carrying it. */}
                            <span
                              className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                                unassigned
                                  ? 'bg-red-50 text-red-600 ring-1 ring-red-200'
                                  : riderLegOf(order).name
                                    ? 'bg-slate-100 text-slate-600'
                                    : 'bg-slate-50 text-slate-300'
                              }`}
                              title={riderLegOf(order).name || 'No rider assigned'}
                            >
                              {riderLegOf(order).name ? initials(riderLegOf(order).name) : '?'}
                            </span>

                            <span className="min-w-0 flex-1">
                              {/* Line one: when it is due, and where it stands.
                                  On a phone these are the two facts that decide
                                  whether the row is worth opening. */}
                              <span className="flex items-center justify-between gap-2">
                                <span className={`text-sm font-semibold leading-tight ${
                                  late ? 'text-red-600' : settled ? 'text-slate-400' : 'text-slate-900'
                                }`}>
                                  {formatDue(order)}
                                </span>
                                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${theme.bg} ${theme.text}`}>
                                  {theme.label}
                                </span>
                              </span>

                              {/* Line two: which parcel. */}
                              <span className="mt-0.5 block font-mono text-sm font-semibold text-slate-900">
                                {order.trackingCode}
                              </span>

                              {/* Line three: who and where to. */}
                              <span className="block truncate text-sm text-slate-500">
                                {riderLegOf(order).name ? (
                                  <>{riderLegOf(order).name} <span className="text-slate-300">·</span> </>
                                ) : (
                                  <span className="font-medium text-red-600">Unassigned <span className="text-slate-300">·</span> </span>
                                )}
                                to {order.destinationRegion || order.dropoffAddress}
                              </span>

                              {/* What the switch adds, on every row at once. */}
                              {fullDetail && (
                                <span className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 pt-2 text-xs text-slate-500">
                                  <span>{order.packageWeightKg}kg</span>
                                  <span className="font-medium text-slate-900 tabular-nums">
                                    {order.currency} {(order.priceAmount / 100).toFixed(2)}
                                  </span>
                                  <span className={order.paymentStatus === 'paid' ? 'text-emerald-700' : 'text-amber-700'}>
                                    {order.paymentStatus === 'paid' ? 'Paid' : 'Payment due'}
                                  </span>
                                  <span className="hidden sm:inline truncate">{order.pickupAddress}</span>
                                  <span className="text-slate-400">Booked {formatBooked(order.createdAt)}</span>
                                </span>
                              )}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Pager */}
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 px-1 text-sm text-slate-500">
                    <span>
                      Showing {(page - 1) * PAGE_SIZE + 1}&ndash;{Math.min(page * PAGE_SIZE, boardOrders.length)} of {boardOrders.length}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setPipelinePage((p) => Math.max(1, p - 1))}
                        disabled={page <= 1}
                        className="min-h-11 px-3.5 rounded-2xl border border-slate-200/80 bg-white text-sm font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                      >
                        &lsaquo; Prev
                      </button>
                      <span className="font-mono">Page {page} / {totalPages}</span>
                      <button
                        onClick={() => setPipelinePage((p) => Math.min(totalPages, p + 1))}
                        disabled={page >= totalPages}
                        className="min-h-11 px-3.5 rounded-2xl border border-slate-200/80 bg-white text-sm font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Next &rsaquo;
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()
          )}

        </div>
      )}

      {/* ----------------- SUB TAB: PAYMENTS LEDGER ----------------- */}
      {activeSubTab === 'payments' && (
        <div className="space-y-6" id="dash_subtab_payments">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Payments ledger</h2>
              <p className="text-sm text-slate-500 mt-0.5">Every transaction recorded against an order, newest first.</p>
            </div>
          </div>

          {/* ---------- THE DAY'S CASH ----------
              Closing the books is a different job from looking up one
              transaction, and it is the one with a deadline, so it sits first.

              Split by where the money physically is rather than by method.
              Cash and mobile money both arrive as `manual`; what somebody needs
              at six o'clock is which of it is in the room and which is still in
              a courier's pocket. */}
          {canSeeRevenue && dayCash && (
            <div className="gd-panel overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-100">
                <div>
                  <h3 className="text-base font-medium text-slate-900">Cash for the day</h3>
                  <p className="text-sm text-slate-500 mt-0.5">
                    {new Date(dayCash.date + 'T00:00:00').toLocaleDateString(undefined, {
                      weekday: 'long',
                      day: 'numeric',
                      month: 'long',
                    })}
                  </p>
                </div>
                <input
                  type="date"
                  value={cashDate}
                  onChange={(e) => setCashDate(e.target.value)}
                  aria-label="Which day to reconcile"
                  className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-base text-slate-900 outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100 transition-colors"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
                <div className="px-5 py-4">
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Taken today</p>
                  <p className="mt-1 text-2xl font-medium text-slate-900 tabular-nums tracking-tight">
                    {dayCash.currency} {(dayCash.total / 100).toFixed(2)}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-500">
                    across {dayCash.count} payment{dayCash.count === 1 ? '' : 's'}
                  </p>
                </div>

                <div className="px-5 py-4">
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Keyed in by staff</p>
                  <p className="mt-1 text-2xl font-medium text-slate-900 tabular-nums tracking-tight">
                    {dayCash.currency} {(dayCash.recordedByStaff.amount / 100).toFixed(2)}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-500">
                    across {dayCash.recordedByStaff.count} payment{dayCash.recordedByStaff.count === 1 ? '' : 's'}
                  </p>
                </div>

                <div className="px-5 py-4">
                  <p className="text-xs font-medium uppercase tracking-wider text-amber-700">Waiting to be paid</p>
                  <p
                    className={
                      'mt-1 text-2xl font-medium tabular-nums tracking-tight ' +
                      (dayCash.owing.amount > 0 ? 'text-amber-700' : 'text-slate-900')
                    }
                  >
                    {dayCash.currency} {(dayCash.owing.amount / 100).toFixed(2)}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-500">
                    {dayCash.owing.count === 0
                      ? 'nothing stuck at the office'
                      : dayCash.owing.count + ' parcel' + (dayCash.owing.count === 1 ? '' : 's') + ' going nowhere'}
                  </p>
                </div>
              </div>

              {(dayCash.owing.count > 0 || dayCash.lines.length > 0) && (
                <>
                  <button
                    onClick={() => setCashOpen((v) => !v)}
                    className="w-full min-h-12 border-t border-slate-100 text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    {cashOpen ? 'Hide the detail' : 'Show the detail'}
                    <ChevronUp className={'h-4 w-4 transition-transform ' + (cashOpen ? '' : 'rotate-180')} />
                  </button>

                  {cashOpen && (
                    <div className="border-t border-slate-100 px-5 py-4 space-y-5">
                      {dayCash.owing.count > 0 && (
                        <div>
                          <p className="text-xs font-medium uppercase tracking-wider text-amber-700">
                            Billed and not paid
                          </p>
                          <ul className="mt-2 space-y-1.5">
                            {dayCash.owing.orders.map((o) => (
                              <li key={o.trackingCode} className="flex items-baseline justify-between gap-4">
                                <span className="font-mono text-sm text-slate-700">
                                  {o.trackingCode}
                                  <span className="font-sans text-slate-400">
                                    {' · '}
                                    {o.payer === 'recipient' ? 'recipient pays' : 'sender pays'}
                                  </span>
                                </span>
                                <span className="text-sm font-medium text-amber-800 tabular-nums">
                                  {dayCash.currency} {(o.amount / 100).toFixed(2)}
                                </span>
                              </li>
                            ))}
                          </ul>
                          <p className="mt-2 text-sm text-slate-500">
                            Every one of these is a parcel on a shelf. Nothing goes on a bus until it
                            is paid for, so this list is the queue that is not moving.
                          </p>
                        </div>
                      )}

                      {dayCash.lines.length > 0 && (
                        <div>
                          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Every line</p>
                          <ul className="mt-2 space-y-1.5">
                            {dayCash.lines.map((l, i) => (
                              <li key={l.trackingCode + '-' + i} className="flex items-baseline justify-between gap-4">
                                <span className="min-w-0 truncate font-mono text-sm text-slate-600">
                                  {l.trackingCode}
                                  <span className="font-sans text-slate-400"> · {l.recordedBy}</span>
                                </span>
                                <span className="shrink-0 text-sm text-slate-700 tabular-nums">
                                  {dayCash.currency} {(l.amount / 100).toFixed(2)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {listTruncated !== null && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Showing the most recent {listTruncated.toLocaleString()} records. Older ones are
              not on this screen — narrow the dates to reach them.
            </div>
          )}

          {/* Finding one transaction. Someone rings about a payment and quotes
              whichever detail they have to hand — the tracking code they used
              as the MoMo reference, the number they sent from — so one box
              takes all of them. */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
              <input
                id="filter_payment_search"
                type="search"
                value={paymentSearch}
                onChange={(e) => setPaymentSearch(e.target.value)}
                placeholder="Search tracking code (the reference), sender, phone or note"
                className="w-full min-h-11 rounded-xl border border-slate-200 bg-white pl-10 pr-4 text-sm text-slate-900 placeholder-slate-400 outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500 transition-colors"
              />
            </div>
            {paymentSearch && (
              <div className="flex items-center gap-3 text-sm text-slate-500 shrink-0">
                <span className="tabular-nums">
                  {filteredPayments.length} of {payments.length}
                </span>
                <button
                  onClick={() => setPaymentSearch('')}
                  className="min-h-11 px-3 rounded-xl border border-slate-200 bg-white font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}
          </div>

          {loadingPayments ? (
            <div className="flex py-12 justify-center"><Loader2 className="h-8 w-8 text-red-600 animate-spin" /></div>
          ) : payments.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-slate-200 p-12 text-center text-slate-500 bg-white/60">
              <CreditCard className="h-10 w-10 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-700">No ledger transactions logged</p>
            </div>
          ) : (
            /* Payments Table (paginated 10 / page) */
            (() => {
              const totalPages = Math.max(1, Math.ceil(filteredPayments.length / PAGE_SIZE));
              const page = Math.min(paymentsPage, totalPages);
              const pagePayments = filteredPayments.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

              if (filteredPayments.length === 0) {
                return (
                  <div className="rounded-3xl border border-dashed border-slate-200 p-12 text-center bg-white/60">
                    <Search className="h-10 w-10 text-slate-300 mx-auto mb-3" />
                    <p className="text-sm font-medium text-slate-700">
                      Nothing in the ledger matches "{paymentSearch}"
                    </p>
                    <p className="text-sm text-slate-500 mt-1">
                      A payment only appears here once it has been recorded against an order.
                    </p>
                  </div>
                );
              }

              return (
              <div className="space-y-3">

              <div className="flex items-center justify-between px-1">
                <p className="text-sm text-slate-500">Newest first</p>
                <button
                  onClick={() => setFullDetail((v) => !v)}
                  role="switch"
                  aria-checked={fullDetail}
                  className="flex items-center gap-2.5 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  Full detail
                  <span className={`relative h-6 w-10 rounded-full transition-colors ${fullDetail ? 'bg-red-600' : 'bg-slate-300'}`}>
                    <span className={`absolute top-1 h-4 w-4 rounded-full bg-white transition-all ${fullDetail ? 'left-5' : 'left-1'}`} />
                  </span>
                </button>
              </div>

              {/* The same list mechanics as the board: a row says who and how
                  much, the switch thickens every row at once, and the whole
                  transaction opens in a sheet rather than pushing the list
                  down the page. */}
              <div className="gd-panel overflow-hidden">
                {pagePayments.map((p, i) => {
                  const settled = p.paidAt ?? p.createdAt;
                  return (
                    <button
                      key={p.id}
                      onClick={() => setOpenPayment(p.id)}
                      style={{ animationDelay: `${Math.min(i, 8) * 28}ms` }}
                      className={`gd-row gd-row-in w-full flex flex-wrap items-center gap-x-4 gap-y-2 px-4 sm:px-5 py-3.5 text-left ${
                        i > 0 ? 'border-t border-slate-100' : ''
                      }`}
                    >
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                          p.status === 'success' ? 'bg-emerald-500' :
                          p.status === 'failed' ? 'bg-red-500' : 'bg-amber-400'
                        }`}
                        title={p.status}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-mono text-sm font-semibold text-slate-900">{p.trackingCode}</span>
                        <span className="block truncate text-sm text-slate-500">{p.senderName}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-base font-semibold text-slate-900 tabular-nums">
                          {p.currency} {(p.amount / 100).toFixed(2)}
                        </span>
                        <span className="block text-xs text-slate-400 tabular-nums">
                          {new Date(settled).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                        </span>
                      </span>

                      {fullDetail && (
                        <span className="w-full flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-slate-100 pt-2.5 text-sm text-slate-500">
                          <span className="capitalize">{p.provider}</span>
                          {/* The reference is the tracking code the payer typed
                              into MoMo. An old row's hand-typed transaction ID
                              is kept in the sheet, not repeated here. */}
                          <span className="font-mono text-xs">Ref {p.trackingCode}</span>
                          <span className="font-mono text-xs">{formatPhone(p.senderPhone)}</span>
                          {p.note && <span className="truncate">{p.note}</span>}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 px-1 text-sm text-slate-500">
                <span>
                  Showing {(page - 1) * PAGE_SIZE + 1}&ndash;{Math.min(page * PAGE_SIZE, filteredPayments.length)} of {filteredPayments.length}
                  {paymentSearch && ' matching'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPaymentsPage((p) => Math.max(1, p - 1))}
                    disabled={page <= 1}
                    className="min-h-11 px-3.5 rounded-2xl border border-slate-200/80 bg-white text-sm font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                  >
                    &lsaquo; Prev
                  </button>
                  <span className="font-mono">Page {page} / {totalPages}</span>
                  <button
                    onClick={() => setPaymentsPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page >= totalPages}
                    className="min-h-11 px-3.5 rounded-2xl border border-slate-200/80 bg-white text-sm font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Next &rsaquo;
                  </button>
                </div>
              </div>
              </div>
              );
            })()
          )}
        </div>
      )}

      {/* ----------------- SUB TAB: PRICING CONFIGURATION ----------------- */}
      {activeSubTab === 'pricing' && (
        <div className="mx-auto max-w-2xl" id="dash_subtab_pricing">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-2xl space-y-6">
            
            <div className="pb-4 border-b border-slate-200">
              <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-1.5">
                <Settings className="h-5 w-5 text-red-600" /> Pricing
              </h2>
              <p className="text-sm text-slate-500 mt-1">
                One rate to every town we serve, plus a charge for weight above the
                allowance. Changing these affects future bookings only — orders
                already placed keep the price they were quoted.
              </p>
            </div>

            {pricingSuccessMsg && (
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 text-xs font-semibold flex items-center space-x-2">
                <CheckCircle className="h-5 w-5 text-emerald-600" />
                <span>{pricingSuccessMsg}</span>
              </div>
            )}

            {loadingPricing ? (
              <div className="flex py-6 justify-center"><Loader2 className="h-6 w-6 text-red-600 animate-spin" /></div>
            ) : (
              <form onSubmit={handleUpdatePricing} className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">

                  <div className="rounded-xl border border-slate-200 p-4 bg-slate-50">
                    <Tooltip label="What every parcel costs up to the included weight, to any region. Distance never changes it.">
                      <label htmlFor="input_base_rate" className="block w-fit text-sm font-medium text-slate-500 underline decoration-dotted decoration-slate-300 underline-offset-4 cursor-help">
                        Flat rate
                      </label>
                    </Tooltip>
                    <div className="flex items-center gap-1.5 mt-2">
                      <span className="text-sm font-medium text-slate-500">GHS</span>
                      <input
                        id="input_base_rate"
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={baseRateInput}
                        onChange={(e) => setBaseRateInput(e.target.value)}
                        className="w-full min-h-11 py-2 font-semibold font-mono text-slate-900 border-b border-slate-200 bg-transparent text-lg outline-none focus:border-red-500"
                      />
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 p-4 bg-slate-50">
                    <Tooltip label="The weight the flat rate covers. Anything heavier is charged per whole kilo above this.">
                      <label htmlFor="input_included_kg" className="block w-fit text-sm font-medium text-slate-500 underline decoration-dotted decoration-slate-300 underline-offset-4 cursor-help">
                        Covers up to
                      </label>
                    </Tooltip>
                    <div className="flex items-center gap-1.5 mt-2">
                      <input
                        id="input_included_kg"
                        type="number"
                        step="1"
                        min="1"
                        required
                        value={includedKgInput}
                        onChange={(e) => setIncludedKgInput(e.target.value)}
                        className="w-full min-h-11 py-2 font-semibold font-mono text-slate-900 border-b border-slate-200 bg-transparent text-lg outline-none focus:border-red-500"
                      />
                      <span className="text-sm font-medium text-slate-500">kg</span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 p-4 bg-slate-50">
                    <Tooltip label="Charged per whole kilo over the allowance. Part kilos round up — 3.4kg is billed as 4kg.">
                      <label htmlFor="input_per_extra_kg" className="block w-fit text-sm font-medium text-slate-500 underline decoration-dotted decoration-slate-300 underline-offset-4 cursor-help">
                        Each extra kg
                      </label>
                    </Tooltip>
                    <div className="flex items-center gap-1.5 mt-2">
                      <span className="text-sm font-medium text-slate-500">GHS</span>
                      <input
                        id="input_per_extra_kg"
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={perExtraKgInput}
                        onChange={(e) => setPerExtraKgInput(e.target.value)}
                        className="w-full min-h-11 py-2 font-semibold font-mono text-slate-900 border-b border-slate-200 bg-transparent text-lg outline-none focus:border-red-500"
                      />
                    </div>
                  </div>

                </div>

                {/* What the numbers above actually produce, so a change can be
                    sanity-checked before it is saved. */}
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-sm font-medium text-slate-500">Worked examples</span>
                  <ul className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                    {[1, 3, 5, 10].map((kg) => {
                      const rule = {
                        baseAmount: Math.round(Number(baseRateInput) * 100) || 0,
                        includedKg: Math.round(Number(includedKgInput)) || 1,
                        perExtraKgAmount: Math.round(Number(perExtraKgInput) * 100) || 0,
                        currency: pricing?.currency ?? 'GHS',
                      };
                      return (
                        <li key={kg}>
                          <span className="block text-slate-500">{kg}kg</span>
                          <span className="block font-medium text-slate-900 tabular-nums">
                            {formatAmount(quote(kg, rule).total, rule.currency)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="pt-4 border-t border-slate-200 flex justify-end">
                  <button
                    id="btn_save_pricing"
                    type="submit"
                    disabled={submittingPricing}
                    className="w-full sm:w-auto min-h-12 rounded-xl btn-aurora text-white text-base font-semibold px-6 shadow-lg shadow-red-500/25 transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {submittingPricing ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Saving…</span>
                      </>
                    ) : (
                      <>
                        <span>Save pricing</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}

          </div>
        </div>
      )}

      {activeSubTab === 'fleet' && canSeeRiders && (
        <div className="animate-in fade-in duration-200" id="dash_subtab_fleet">
          <FleetManagement token={token} currentUser={user} />
        </div>
      )}

      {activeSubTab === 'staff' && canManageStaff && (
        <div className="animate-in fade-in duration-200" id="dash_subtab_staff">
          <StaffManagement token={token} currentUser={user} />
        </div>
      )}

      {activeSubTab === 'account' && (
        <div className="animate-in fade-in duration-200" id="dash_subtab_account">
          <AccountSecurity token={token} user={user} />
        </div>
      )}

      {/* ----------------- SUB TAB: GUIDED TOUR -----------------
          Where the tour is started from, and the same information laid out to
          be read rather than walked through. A section of its own, at the
          owner's request, rather than an icon in the header: somebody looking
          for help looks down the menu for it. */}
      {activeSubTab === 'guide' && (
        <div className="animate-in fade-in duration-200 max-w-3xl space-y-6" id="dash_subtab_guide">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-lg font-semibold tracking-tight text-slate-900">Take the guided tour</h2>
            <p className="mt-2 text-base text-slate-600">
              A short walkthrough of each section of the console available to your role. It takes
              about a minute and can be closed at any point.
            </p>
            <button
              type="button"
              id="btn_start_tour"
              onClick={startTour}
              className="mt-5 inline-flex min-h-11 items-center justify-center rounded-xl bg-red-600 px-5 text-sm font-medium text-white hover:bg-red-700 transition-colors cursor-pointer"
            >
              Start the tour
            </button>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-lg font-semibold tracking-tight text-slate-900">Sections at a glance</h2>
            <ul className="mt-4 divide-y divide-slate-100">
              {sectionGuide.map(({ key, icon: Icon, title, body }) => (
                <li key={key} className="py-3 first:pt-0 last:pb-0">
                  <button
                    type="button"
                    onClick={() => goToSection(key)}
                    className="group flex w-full items-start gap-3 rounded-xl text-left cursor-pointer"
                  >
                    <Icon className="mt-0.5 h-5 w-5 shrink-0 text-slate-400 group-hover:text-red-600 transition-colors" />
                    <span className="min-w-0">
                      <span className="block text-base font-medium text-slate-900 group-hover:text-red-700 transition-colors">{title}</span>
                      <span className="mt-0.5 block text-sm text-slate-600">{body}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* ----------------- UNDO OFFER -----------------
          Sits above the drawer, because the change it is offering to take back
          can have been made from inside it. Fifteen seconds is long enough to
          notice a wrong row and short enough that it is gone before it becomes
          scenery — the server's window stays open for ten minutes either way,
          reachable from the order's own drawer. */}
      {undoOffer && canWriteOrders && (
        <div className="fixed inset-x-0 bottom-0 z-[60] flex justify-center px-4 pb-5 pointer-events-none">
          <div className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-2xl border border-slate-700 bg-slate-900 px-4 py-3 shadow-2xl animate-in slide-in-from-bottom-2 fade-in duration-200">
            <div className="min-w-0 flex-1">
              <p className="text-sm text-white">
                <span className="font-mono font-semibold">{undoOffer.trackingCode}</span>
                {' '}moved to{' '}
                <span className="font-medium">{getStatusLabel(undoOffer.to)}</span>
              </p>
              <p className="text-xs text-slate-400">Was {getStatusLabel(undoOffer.from)}</p>
            </div>

            <button
              onClick={() => undoLastChange(undoOffer.orderId)}
              disabled={undoing}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-white/10 hover:bg-white/20 min-h-11 px-3.5 text-sm font-semibold text-white transition-colors disabled:opacity-50 cursor-pointer"
            >
              {undoing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />}
              Undo
            </button>

            <button
              onClick={() => setUndoOffer(null)}
              aria-label="Dismiss"
              className="shrink-0 h-11 w-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* One transaction, in full. */}
      {(() => {
        const p = payments.find((x) => x.id === openPayment);
        if (!p) return null;
        const settled = p.paidAt ?? p.createdAt;
        return (
          <Sheet
            open
            onClose={() => setOpenPayment(null)}
            title={<span className="font-mono">{p.trackingCode}</span>}
            subtitle={`${p.currency} ${(p.amount / 100).toFixed(2)} · ${p.status}`}
          >
            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-sm">
              <div>
                <dt className="text-xs uppercase tracking-wider text-slate-400">Paid by</dt>
                <dd className="mt-0.5 text-slate-900">{p.senderName}</dd>
                <dd className="font-mono text-xs text-slate-500">{formatPhone(p.senderPhone)}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-slate-400">Method</dt>
                <dd className="mt-0.5 capitalize text-slate-900">{p.provider}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-slate-400">Settled</dt>
                <dd className="mt-0.5 text-slate-900 tabular-nums">
                  {new Date(settled).toLocaleString(undefined, {
                    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                  })}
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-slate-400">Recorded by</dt>
                <dd className="mt-0.5 text-slate-900">{p.recordedByAdminId ? 'Staff' : 'Automation'}</dd>
              </div>
              <div className="col-span-2">
                {/* What the payer typed into the MoMo reference field, and
                    what the transfer was matched by. */}
                <dt className="text-xs uppercase tracking-wider text-slate-400">Reference</dt>
                <dd className="mt-0.5 break-all font-mono text-sm font-semibold text-slate-900">
                  {p.trackingCode}
                </dd>
              </div>
              {/* Only on rows that have one: payments recorded before the
                  tracking code became the reference, when staff typed the
                  network's transaction ID in by hand, and any a provider
                  webhook settles in future. Shown so nothing is lost. */}
              {p.providerReference && (
                <div className="col-span-2">
                  <dt className="text-xs uppercase tracking-wider text-slate-400">Transaction ID</dt>
                  <dd className="mt-0.5 break-all font-mono text-xs text-slate-700">
                    {p.providerReference}
                  </dd>
                </div>
              )}
              {p.note && (
                <div className="col-span-2">
                  <dt className="text-xs uppercase tracking-wider text-slate-400">Note</dt>
                  <dd className="mt-0.5 text-slate-700">{p.note}</dd>
                </div>
              )}
            </dl>
          </Sheet>
        );
      })()}

      {counterOpen && token && (
        <CounterBooking
          token={token}
          pricing={pricing}
          canTakePayment={canRecordPayment}
          onClose={() => setCounterOpen(false)}
          onBooked={(order, paid) => {
            setCounterOpen(false);
            setPrinting({ order, payments: paid });
            fetchOrders();
            fetchStats();
            if (paid.length) fetchPayments();
          }}
        />
      )}

      {printing && (
        <PrintSlip order={printing.order} payments={printing.payments} onClose={() => setPrinting(null)} />
      )}

      {/* ----------------- THE ORDER SCREEN -----------------
          One parcel, in a sheet that rises over the board. The board does not
          move while it is open and is exactly where it was when it closes.

          Nothing folds. The side panel was 512px wide and had to hide five
          sections to fit; a sheet is as tall as the screen, so everything is
          simply there, in the order somebody works through it: what and where,
          then the action, then who to ring, then the record. */}
      {selectedOrderId && (
        <Sheet
          open
          onClose={() => setSelectedOrderId(null)}
          title={
            loadingOrderDetails || !selectedOrderDetails
              ? 'Loading'
              : <span className="font-mono">{selectedOrderDetails.order.trackingCode}</span>
          }
          subtitle={
            selectedOrderDetails && (
              <span className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  STATUS_ORDER.find((x) => x.key === selectedOrderDetails.order.status)?.bg ?? 'bg-slate-100'
                } ${
                  STATUS_ORDER.find((x) => x.key === selectedOrderDetails.order.status)?.text ?? 'text-slate-700'
                }`}>
                  {getStatusLabel(selectedOrderDetails.order.status)}
                </span>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  selectedOrderDetails.order.paymentStatus === 'paid'
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-amber-50 text-amber-700'
                }`}>
                  {selectedOrderDetails.order.paymentStatus === 'paid' ? 'Paid' : 'Payment due'}
                </span>
                <span className="text-slate-400">
                  {selectedOrderDetails.order.currency}{' '}
                  {(selectedOrderDetails.order.priceAmount / 100).toFixed(2)}
                  {/* Said here because this figure is quoted down the phone. An
                      unweighed parcel is carrying a guess the customer made at
                      home, and nothing else on this screen admitted that. */}
                  {!selectedOrderDetails.order.priceConfirmedAt && (
                    <span className="ml-1 text-amber-600">estimate</span>
                  )}
                </span>
              </span>
            )
          }
          footer={
            canWriteOrders && selectedOrderDetails && advanceStatus(selectedOrderDetails.order.status) ? (
              <div className="space-y-2">
                <button
                  id="btn_trigger_next_status"
                  onClick={() => handleUpdateStatus(advanceStatus(selectedOrderDetails.order.status)!)}
                  disabled={submittingStatus}
                  // 56px is a thumb target on a phone. With a mouse it is just
                  // a loud slab, so it comes down to 48 from sm up.
                  className="btn-aurora w-full min-h-14 sm:min-h-12 flex items-center justify-center gap-2 rounded-2xl text-base sm:text-sm font-semibold text-white cursor-pointer disabled:opacity-60"
                >
                  {submittingStatus ? <Loader2 className="h-5 w-5 animate-spin" /> : <ArrowRight className="h-5 w-5" />}
                  Move to {getStatusLabel(advanceStatus(selectedOrderDetails.order.status)!)}
                </button>
                {drawerUndo?.ok === true && (
                  <button
                    onClick={() => undoLastChange(selectedOrderDetails.order.id)}
                    disabled={undoing}
                    className="w-full min-h-11 flex items-center justify-center gap-2 rounded-2xl text-sm font-medium text-slate-500 hover:text-slate-900 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {undoing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />}
                    {drawerUndo.wasUndo ? 'Redo' : 'Undo'} — back to {getStatusLabel(drawerUndo.previous)}
                  </button>
                )}
              </div>
            ) : null
          }
        >
          {loadingOrderDetails || !selectedOrderDetails ? (
            <div className="flex h-40 items-center justify-center">
              <Loader2 className="h-7 w-7 animate-spin text-red-600" />
            </div>
          ) : (
            <div className="space-y-6">

              {/* Where it goes, and when. */}
              <div className="rounded-2xl bg-slate-50 p-4">
                <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Collect from</p>
                <p className="mt-1 text-sm leading-snug text-slate-900">
                  {selectedOrderDetails.order.pickupAddress}
                </p>
                {selectedOrderDetails.order.pickupNotes && (
                  <p className="text-sm text-slate-500">{selectedOrderDetails.order.pickupNotes}</p>
                )}
                <p className="mt-3 text-xs font-medium uppercase tracking-wider text-slate-400">Deliver to</p>
                <p className="mt-1 text-sm leading-snug text-slate-900">
                  {selectedOrderDetails.order.dropoffAddress}
                </p>
                {selectedOrderDetails.order.dropoffNotes && (
                  <p className="text-sm text-slate-500">{selectedOrderDetails.order.dropoffNotes}</p>
                )}
                <p className="mt-3 border-t border-slate-200 pt-3 text-sm text-slate-600">
                  Collection {formatPickup(selectedOrderDetails.order.scheduledPickupAt)}
                  <span className="text-slate-300"> · </span>
                  {selectedOrderDetails.order.actualWeightKg
                    ? `${selectedOrderDetails.order.actualWeightKg}kg on the scale`
                    : `${selectedOrderDetails.order.packageWeightKg}kg declared`}
                  <span className="text-slate-300"> · </span>
                  {selectedOrderDetails.order.packageDescription}
                </p>
              </div>

              {/* Label + receipt. Only once weighed: a label carrying a
                  guessed weight and an estimated price is a label that has to
                  be reprinted. */}
              {selectedOrderDetails.order.priceConfirmedAt ? (
                <button
                  onClick={() => setPrinting({ order: selectedOrderDetails.order, payments: selectedOrderDetails.payments })}
                  className="w-full min-h-12 flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <Printer className="h-4 w-4" /> Print label and receipt
                </button>
              ) : (
                <p className="flex items-center gap-2 text-sm text-slate-400">
                  <Printer className="h-4 w-4" /> Label and receipt print once it is weighed.
                </p>
              )}

              {/* ---------- WEIGH-IN ----------
                  The price on every other screen is an estimate until this
                  happens: the booking form quotes from a weight the customer
                  guessed at home. Weighing re-prices against the live rule and,
                  if the figure moved, texts the sender — which is the promise
                  the terms page makes about not charging a difference quietly. */}
              {canWriteOrders && (
                selectedOrderDetails.order.priceConfirmedAt ? (
                  <div className="rounded-2xl border border-slate-200 p-4">
                    <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Weighed</p>
                    {/* The weight can be absent on a parcel whose price was
                        confirmed before the scale was wired into the console.
                        Printing a bare "kg" there reads as a broken field. */}
                    <p className="mt-1 text-sm text-slate-900">
                      {selectedOrderDetails.order.actualWeightKg
                        ? `${selectedOrderDetails.order.actualWeightKg}kg on the office scale · `
                        : ''}
                      price confirmed at{' '}
                      {formatAmount(
                        selectedOrderDetails.order.priceAmount,
                        selectedOrderDetails.order.currency
                      )}
                    </p>
                    {/* Survives the panel switching to this branch, which is
                        what a successful weigh-in causes. */}
                    {weighNotice && (
                      <p className="mt-2 text-sm font-medium text-emerald-700">{weighNotice}</p>
                    )}
                  </div>
                ) : selectedOrderDetails.order.paymentStatus === 'paid' ? (
                  <div className="rounded-2xl border border-slate-200 p-4">
                    <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Weigh-in</p>
                    <p className="mt-1 text-sm text-slate-500">
                      Already paid for, so it cannot be re-priced. The estimate stands.
                    </p>
                  </div>
                ) : (
                  <form onSubmit={handleWeigh} className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4 space-y-3">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wider text-amber-800">Weigh it in</p>
                      <p className="mt-1 text-sm text-amber-800/80">
                        Still the{' '}
                        {formatAmount(
                          selectedOrderDetails.order.priceAmount,
                          selectedOrderDetails.order.currency
                        )}{' '}
                        estimate from {selectedOrderDetails.order.packageWeightKg}kg declared. Confirming
                        the scale weight sends the bill and is what lets the parcel travel.
                      </p>
                    </div>

                    <div className="flex gap-2">
                      <input
                        id="input_scale_weight"
                        type="number" step="0.01" min="0.01" max="100" required
                        value={scaleWeight}
                        onChange={(e) => setScaleWeight(e.target.value)}
                        placeholder="Weight from the scale, in kg"
                        className="flex-1 min-h-11 rounded-xl border border-amber-200 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                      />
                      <button
                        id="btn_confirm_weight"
                        type="submit"
                        disabled={submittingWeight}
                        className="min-h-11 px-5 flex items-center justify-center gap-2 rounded-xl bg-amber-600 text-sm font-semibold text-white hover:bg-amber-500 transition-colors cursor-pointer disabled:opacity-60"
                      >
                        {submittingWeight ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                        Confirm
                      </button>
                    </div>

                    {/* What it will cost, before committing to it. Priced by the
                        same function the server charges by, against the same
                        live rule, so this cannot promise a figure and then
                        record a different one. */}
                    {pricing && Number(scaleWeight) > 0 && (() => {
                      const next = quote(Number(scaleWeight), pricing).total;
                      const was = selectedOrderDetails.order.priceAmount;
                      const currency = selectedOrderDetails.order.currency;
                      const payer =
                        selectedOrderDetails.order.payer === 'recipient' ? 'the recipient' : 'the sender';
                      return (
                        <p className="text-sm font-medium text-amber-900">
                          {next === was
                            ? `${formatAmount(was, currency)}, unchanged. The bill goes to ${payer}.`
                            : `${formatAmount(was, currency)} → ${formatAmount(next, currency)}. The bill goes to ${payer}.`}
                        </p>
                      );
                    })()}

                    {weighNotice && (
                      <p className="text-sm font-medium text-emerald-700">{weighNotice}</p>
                    )}
                  </form>
                )
              )}

              {/* Who to ring. Both numbers, because either end can go wrong. */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 p-4">
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Sender</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{selectedOrderDetails.order.senderName}</p>
                  <a href={`tel:${selectedOrderDetails.order.senderPhone}`}
                     className="mt-1.5 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-red-700">
                    <Phone className="h-4 w-4" />
                    {formatPhone(selectedOrderDetails.order.senderPhone)}
                  </a>
                </div>
                <div className="rounded-2xl border border-slate-200 p-4">
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Recipient</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{selectedOrderDetails.order.recipientName}</p>
                  <a href={`tel:${selectedOrderDetails.order.recipientPhone}`}
                     className="mt-1.5 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-red-700">
                    <Phone className="h-4 w-4" />
                    {formatPhone(selectedOrderDetails.order.recipientPhone)}
                  </a>
                </div>
              </div>

              {/* Who is carrying it, and the way to change that.
                  The assigner only ever gives work to a FREE rider, which is
                  right until a bike breaks down halfway — so this picker will
                  knowingly put a second parcel on a busy rider. The person
                  clicking can see the road; the automation cannot. */}
              <div className="rounded-2xl border border-slate-200 p-4">
                <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Courier</p>
                <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Truck className="h-4 w-4 text-red-600" />
                  {riderLegOf(selectedOrderDetails.order).name || 'Unassigned'}
                </p>

                {canWriteOrders &&
                  selectedOrderDetails.order.status !== 'dispatched' &&
                  selectedOrderDetails.order.status !== 'cancelled' && (
                    <div className="mt-3 space-y-2">
                      <SelectModal
                        value={riderLegOf(selectedOrderDetails.order).id ?? ''}
                        disabled={submittingRider}
                        onChange={handleReassign}
                        title="Who is carrying this?"
                        placeholder="Choose a courier"
                        subtitle="Riders already carrying something can still be given this one — you can see the road, the assigner cannot."
                        options={[
                          {
                            value: '',
                            label: 'Nobody — back in the queue',
                            hint: 'The next free rider picks it up automatically.',
                          },
                          ...fleet
                            .filter((r) => r.active)
                            .map((r) => ({
                              value: r.id,
                              label: r.name,
                              hint:
                                r.carrying > 0
                                  ? `Already carrying ${r.carrying}`
                                  : 'Free',
                            })),
                        ]}
                        className="w-full min-h-11 rounded-xl border border-slate-200 px-3.5 text-sm font-medium text-slate-700 flex items-center justify-between gap-2 outline-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
                      />

                      {submittingRider && (
                        <p className="flex items-center gap-2 text-sm text-slate-500">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Changing the courier…
                        </p>
                      )}

                      {riderNotice && (
                        <p className="text-sm font-medium text-slate-700">{riderNotice}</p>
                      )}
                    </div>
                  )}
              </div>

              {/* ---------- THE BUS ---------- The end of our job. */}
              {canWriteOrders && (
                selectedOrderDetails.order.status === 'dispatched' ? (
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4">
                    <p className="text-xs font-medium uppercase tracking-wider text-emerald-800">On the bus</p>
                    <p className="mt-1 text-sm text-slate-600">
                      Both the sender and the recipient were texted.
                    </p>
                    {busNotice && (
                      <p className="mt-2 text-sm font-medium text-emerald-700">{busNotice}</p>
                    )}
                  </div>
                ) : selectedOrderDetails.order.status === 'cancelled' ? null : selectedOrderDetails.order.paymentStatus !== 'paid' ? (
                  <div className="rounded-2xl border border-slate-200 p-4">
                    <p className="text-xs font-medium uppercase tracking-wider text-slate-400">The bus</p>
                    <p className="mt-1 text-sm text-slate-500">
                      Not paid for yet. Nothing goes on a bus until it clears — past the
                      station there is no way to collect.
                    </p>
                  </div>
                ) : (
                  <form onSubmit={handleDispatch} className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wider text-emerald-800">Put it on the bus</p>
                      <p className="mt-1 text-sm text-emerald-800/80">
                        Both the sender and the recipient are texted once you confirm.
                      </p>
                    </div>

                    <button
                      id="btn_confirm_bus"
                      type="submit"
                      disabled={submittingBus}
                      className="min-h-11 px-5 flex items-center justify-center gap-2 rounded-xl bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-500 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      {submittingBus ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                      Dispatch
                    </button>

                    {busNotice && (
                      <p className="text-sm font-medium text-emerald-700">{busNotice}</p>
                    )}
                  </form>
                )
              )}

              {/* Moves the Advance button does not cover. */}
              {canWriteOrders && nextStatuses(selectedOrderDetails.order.status).filter(
                (k) => k !== advanceStatus(selectedOrderDetails.order.status)
              ).length > 0 && (
                <div>
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Other moves</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {nextStatuses(selectedOrderDetails.order.status)
                      .filter((k) => k !== advanceStatus(selectedOrderDetails.order.status))
                      .map((key) => (
                        <button
                          key={key}
                          disabled={submittingStatus}
                          onClick={() => handleUpdateStatus(key)}
                          className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {getStatusLabel(key)}
                        </button>
                      ))}
                  </div>
                  <input
                    id="input_status_note"
                    type="text"
                    value={statusNote}
                    onChange={(e) => setStatusNote(e.target.value)}
                    placeholder="Note for the record (optional)"
                    className="mt-2 w-full min-h-11 rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900 outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100 transition-colors"
                  />
                </div>
              )}

              {/* Money owed, and the way to settle it. */}
              {canRecordPayment && selectedOrderDetails.order.paymentStatus !== 'paid' && (
                <form onSubmit={handleRecordPayment} className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                  <p className="text-xs font-medium uppercase tracking-wider text-emerald-800">Record a payment</p>

                  {/* The check, in the order it is done: find the transfer
                      carrying this reference, confirm the amount, record it.

                      There used to be a box here for the MoMo transaction ID.
                      It is gone because the match now runs the other way: the
                      bill tells the payer to put the tracking code in the MoMo
                      reference field, so the code is something to LOOK FOR in
                      the office phone's messages, not something to type. It
                      copies so it can be pasted into a search of them. */}
                  <div className="rounded-xl border border-dashed border-emerald-300 bg-white px-3.5 py-3">
                    <p className="text-xs text-slate-500">Find the MoMo transfer with reference</p>
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <span id="reconcile_reference" className="font-mono text-xl font-semibold tracking-tight text-slate-900">
                        {selectedOrderDetails.order.trackingCode}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          // Refused on some browsers; the code is printed
                          // right beside the button either way.
                          navigator.clipboard?.writeText(selectedOrderDetails.order.trackingCode).then(
                            () => { setCopiedPaymentRef(true); setTimeout(() => setCopiedPaymentRef(false), 2000); },
                            () => {}
                          );
                        }}
                        className="shrink-0 min-h-11 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        {copiedPaymentRef ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <p className="mt-1.5 text-xs text-slate-500">
                      Confirm it is for {formatAmount(selectedOrderDetails.order.priceAmount, selectedOrderDetails.order.currency)}, then record it.
                    </p>
                  </div>

                  <input
                    id="input_reconcile_amount"
                    type="number" step="0.01" required
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    placeholder="Amount"
                    aria-label="Amount received"
                    className="w-full min-h-11 rounded-xl border border-emerald-200 bg-white px-3 text-sm font-semibold text-slate-900 outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100"
                  />
                  <input
                    id="input_reconcile_note"
                    type="text" required
                    value={paymentNote}
                    onChange={(e) => setPaymentNote(e.target.value)}
                    placeholder="What was seen — MoMo message with this reference, cash counted"
                    className="w-full min-h-11 rounded-xl border border-emerald-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100"
                  />
                  <button
                    id="btn_confirm_reconcile"
                    type="submit"
                    disabled={submittingPayment}
                    className="w-full min-h-12 flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-500 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {submittingPayment ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                    Record it
                  </button>
                </form>
              )}

              {/* What has happened, newest first. */}
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-slate-400">
                  History
                </p>
                <ol className="mt-2 space-y-3.5">
                  {selectedOrderDetails.history.map((log) => (
                    <li key={log.id} className="text-sm">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="font-medium text-slate-900">{getStatusLabel(log.status)}</span>
                        <span className="shrink-0 font-mono text-xs text-slate-400 tabular-nums">
                          {new Date(log.changedAt).toLocaleString(undefined, {
                            day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="mt-0.5 leading-relaxed text-slate-600">{log.note}</p>
                      {log.changedByName && (
                        <p className="text-xs text-slate-400">by {log.changedByName}</p>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          )}
        </Sheet>
      )}

          </div>
        </div>
      </div>

      <Tour steps={tourSteps} open={tourOpen} onClose={closeTour} />
    </div>
  );
}
