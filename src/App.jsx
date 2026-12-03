import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  Bus, Car, Bell, Search, Calendar, Printer, Plus, Users, ShieldAlert,
  Wrench, X, CheckCircle2, XCircle, Clock, AlertTriangle, ChevronRight,
  LogIn, LogOut, ClipboardList, BarChart3, Copy, Siren, MapPin,
  UserCog, Trash2, Loader2, Info, Lock, Wifi, WifiOff
} from "lucide-react";
import { supabase } from "./supabaseClient";

/* ---------------------------------------------------------------------- */
/*  Constants                                                              */
/* ---------------------------------------------------------------------- */

const PURPOSES = [
  "Pharmacy visit", "Hospital appointment", "GP appointment", "Home visit",
  "Shopping trip", "Planned celebration", "Day centre", "Family visit", "Other",
];

const DURATIONS = [30, 45, 60, 90, 120, 180, 240];
const TURNAROUND_MIN = 15; // buffer minutes between bookings on the same vehicle

const ROLE_LABEL = {
  coordinator: "Activity Coordinator",
  care_staff: "Care Staff",
  management: "Management",
};

const STATUS_STYLE = {
  pending: { badge: "bg-amber-100 text-amber-800 border-amber-300", bar: "border-l-amber-500", label: "Pending approval" },
  approved: { badge: "bg-teal-100 text-teal-800 border-teal-300", bar: "border-l-teal-600", label: "Approved" },
  declined: { badge: "bg-rose-100 text-rose-800 border-rose-300", bar: "border-l-rose-500", label: "Declined" },
  cancelled: { badge: "bg-slate-200 text-slate-600 border-slate-300", bar: "border-l-slate-400", label: "Cancelled" },
};

function todayISO() { return new Date().toISOString().slice(0, 10); }
function nowTimeHM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function toMinutes(hm) { const [h, m] = hm.split(":").map(Number); return h * 60 + m; }
function fmtTime(hm) {
  const [h, m] = hm.split(":").map(Number);
  const period = h >= 12 ? "pm" : "am";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")}${period}`;
}
function fmtDate(iso) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

/* ---------------------------------------------------------------------- */
/*  DB <-> app-shape mapping                                              */
/*  (DB columns are snake_case; the UI below uses camelCase, unchanged    */
/*  from the original prototype so the components didn't need a rewrite) */
/* ---------------------------------------------------------------------- */

function bookingFromRow(r) {
  return {
    id: r.id, date: r.date, time: r.time?.slice(0, 5) ?? r.time, duration: r.duration,
    destination: r.destination, purpose: r.purpose, vehicleId: r.vehicle_id,
    passengers: r.passengers || [], caregiverId: r.caregiver_id, notes: r.notes || "",
    staffNotes: r.staff_notes || [], riskChecklist: r.risk_checklist || {},
    emergency: r.emergency, status: r.status, createdBy: r.created_by, createdAt: r.created_at,
    approvedBy: r.approved_by, approvedAt: r.approved_at, history: r.history || [],
  };
}
function vehicleFromRow(r) {
  return { id: r.id, name: r.name, type: r.type, capacity: r.capacity, wheelchairAccess: r.wheelchair_access, seatType: r.seat_type, status: r.status, maintenanceNote: r.maintenance_note || "" };
}
function serviceUserFromRow(r) {
  return { id: r.id, name: r.name, mobilityNeeds: r.mobility_needs, behaviouralNeeds: r.behavioural_needs, medicalNeeds: r.medical_needs, wheelchairUser: r.wheelchair_user };
}
function staffFromRow(r) { return { id: r.id, name: r.name, role: r.role, email: r.email }; }
function notificationFromRow(r) { return { id: r.id, message: r.message, type: r.type, at: r.at, read: r.read }; }
function auditFromRow(r) { return { id: r.id, at: r.at, by: r.by, action: r.action, detail: r.detail }; }

/* ---------------------------------------------------------------------- */
/*  Root component                                                        */
/* ---------------------------------------------------------------------- */

export default function TransportBookingApp() {
  const [session, setSession] = useState(undefined); // undefined = checking, null = signed out
  const [currentUser, setCurrentUser] = useState(null); // row from `staff`, mapped
  const [provisionError, setProvisionError] = useState(false);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState(true);

  const [tab, setTab] = useState("dashboard");
  const [notifOpen, setNotifOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [editingBooking, setEditingBooking] = useState(null);
  const [prefillDate, setPrefillDate] = useState(null);
  const [duplicateSource, setDuplicateSource] = useState(null);

  /* --- auth: watch session, load matching staff row -------------------- */
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => setSession(session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => setSession(session));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session === undefined) return;
    if (session === null) { setCurrentUser(null); return; }
    (async () => {
      const { data: row, error } = await supabase.from("staff").select("*").eq("id", session.user.id).maybeSingle();
      if (error || !row) { setProvisionError(true); setCurrentUser(null); return; }
      setProvisionError(false);
      setCurrentUser(staffFromRow(row));
    })();
  }, [session]);

  /* --- data: initial load + realtime sync across every device ---------- */
  const fetchAll = useCallback(async () => {
    const [v, su, st, bk, nt, al] = await Promise.all([
      supabase.from("vehicles").select("*").order("id"),
      supabase.from("service_users").select("*").order("name"),
      supabase.from("staff").select("*").order("name"),
      supabase.from("bookings").select("*").order("date", { ascending: false }).order("time", { ascending: false }),
      supabase.from("notifications").select("*").order("at", { ascending: false }).limit(50),
      supabase.from("audit_log").select("*").order("at", { ascending: false }).limit(300),
    ]);
    setOnline(![v, su, st, bk, nt, al].some((r) => r.error));
    setData({
      vehicles: (v.data || []).map(vehicleFromRow),
      serviceUsers: (su.data || []).map(serviceUserFromRow),
      staff: (st.data || []).map(staffFromRow),
      bookings: (bk.data || []).map(bookingFromRow),
      notifications: (nt.data || []).map(notificationFromRow),
      auditLog: (al.data || []).map(auditFromRow),
    });
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!currentUser) return;
    fetchAll();
    const channel = supabase
      .channel("transport-booking-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, fetchAll)
      .on("postgres_changes", { event: "*", schema: "public", table: "vehicles" }, fetchAll)
      .on("postgres_changes", { event: "*", schema: "public", table: "notifications" }, fetchAll)
      .on("postgres_changes", { event: "*", schema: "public", table: "audit_log" }, fetchAll)
      .subscribe();
    return () => supabase.removeChannel(channel);
  }, [currentUser, fetchAll]);

  /* --- write helpers ----------------------------------------------------- */

  async function addAudit(action, detail) {
    await supabase.from("audit_log").insert({ by: currentUser.name, action, detail });
  }
  async function addNotification(message, type = "info") {
    await supabase.from("notifications").insert({ message, type });
  }

  function vehicleConflict(vehicleId, date, time, duration, excludeId) {
    if (!data) return null;
    const start = toMinutes(time) - TURNAROUND_MIN;
    const end = toMinutes(time) + duration + TURNAROUND_MIN;
    return data.bookings.find((b) => {
      if (b.id === excludeId) return false;
      if (b.vehicleId !== vehicleId || b.date !== date) return false;
      if (b.status === "declined" || b.status === "cancelled") return false;
      const bs = toMinutes(b.time);
      const be = bs + b.duration;
      return start < be && bs < end;
    });
  }

  async function createBooking(payload) {
    const status = payload.emergency ? "approved" : "pending";
    const row = {
      date: payload.date, time: payload.time, duration: payload.duration,
      destination: payload.destination, purpose: payload.purpose, vehicle_id: payload.vehicleId,
      passengers: payload.passengers, caregiver_id: payload.caregiverId, notes: payload.notes,
      staff_notes: [], risk_checklist: payload.riskChecklist, emergency: payload.emergency,
      status, created_by: currentUser.name,
      approved_by: payload.emergency ? `${currentUser.name} (emergency override)` : null,
      approved_at: payload.emergency ? new Date().toISOString() : null,
      history: [{ at: new Date().toISOString(), by: currentUser.name, action: "Created", detail: payload.emergency ? "Emergency override — auto-approved" : "Booking submitted for approval" }],
    };
    const { error } = await supabase.from("bookings").insert(row);
    if (error) { alert("Couldn't save the booking: " + error.message); return; }
    await addAudit("Booking created", `${payload.destination} on ${payload.date} at ${fmtTime(payload.time)} (${payload.emergency ? "emergency override" : "pending approval"})`);
    await addNotification(
      payload.emergency
        ? `🚨 Emergency booking auto-approved: ${payload.destination} (${fmtDate(payload.date)}, ${fmtTime(payload.time)})`
        : `New booking awaiting approval: ${payload.destination} (${fmtDate(payload.date)}, ${fmtTime(payload.time)})`,
      payload.emergency ? "emergency" : "pending"
    );
    fetchAll();
  }

  async function updateBookingStatus(id, status, note) {
    const b = data.bookings.find((x) => x.id === id);
    if (!b) return;
    const history = [...b.history, { at: new Date().toISOString(), by: currentUser.name, action: status === "approved" ? "Approved" : status === "declined" ? "Declined" : "Cancelled", detail: note || "" }];
    const updates = { status, history };
    if (status === "approved") { updates.approved_by = currentUser.name; updates.approved_at = new Date().toISOString(); }
    const { error } = await supabase.from("bookings").update(updates).eq("id", id);
    if (error) { alert("Couldn't update the booking: " + error.message); return; }
    await addAudit(`Booking ${status}`, `${b.destination} on ${b.date} at ${fmtTime(b.time)}${note ? ` — ${note}` : ""}`);
    await addNotification(`Booking ${status}: ${b.destination} (${fmtDate(b.date)}, ${fmtTime(b.time)})${note ? ` — ${note}` : ""}`, status);
    fetchAll();
  }

  async function modifyBooking(id, updates, note) {
    const b = data.bookings.find((x) => x.id === id);
    if (!b) return;
    const history = [...b.history, { at: new Date().toISOString(), by: currentUser.name, action: "Modified", detail: note || "Details updated by coordinator" }];
    const row = { history };
    if ("vehicleId" in updates) row.vehicle_id = updates.vehicleId;
    if ("date" in updates) row.date = updates.date;
    if ("time" in updates) row.time = updates.time;
    if ("duration" in updates) row.duration = updates.duration;
    const { error } = await supabase.from("bookings").update(row).eq("id", id);
    if (error) { alert("Couldn't modify the booking: " + error.message); return; }
    await addAudit("Booking modified", `${b.destination} on ${b.date} at ${fmtTime(b.time)} — ${note || "details updated"}`);
    await addNotification(`Booking updated: ${b.destination} (${fmtDate(b.date)}, ${fmtTime(b.time)}) — ${note || "see details"}`, "info");
    fetchAll();
  }

  async function addStaffNote(id, note) {
    const b = data.bookings.find((x) => x.id === id);
    if (!b) return;
    const staffNotes = [...(b.staffNotes || []), { text: note, by: currentUser.name, at: new Date().toISOString() }];
    const history = [...b.history, { at: new Date().toISOString(), by: currentUser.name, action: "Note added", detail: note }];
    const { error } = await supabase.from("bookings").update({ staff_notes: staffNotes, history }).eq("id", id);
    if (error) { alert("Couldn't add the note: " + error.message); return; }
    await addAudit("Note added to booking", `${b.destination} on ${b.date}: "${note}"`);
    await addNotification(`Note added to ${b.destination} (${fmtDate(b.date)}): "${note}"`, "info");
    fetchAll();
  }

  async function setVehicleStatus(vehicleId, status, note) {
    const v = data.vehicles.find((x) => x.id === vehicleId);
    if (!v) return;
    const { error } = await supabase.from("vehicles").update({ status, maintenance_note: status === "maintenance" ? note : "" }).eq("id", vehicleId);
    if (error) { alert("Couldn't update the vehicle: " + error.message); return; }
    await addAudit("Vehicle status changed", `${v.name} set to ${status}${note ? ` — ${note}` : ""}`);
    await addNotification(`${v.name} is now ${status === "maintenance" ? "in maintenance mode (unavailable)" : "available"}`, "info");
    fetchAll();
  }

  async function markNotificationsRead() {
    const unread = data.notifications.filter((n) => !n.read).map((n) => n.id);
    if (unread.length === 0) return;
    await supabase.from("notifications").update({ read: true }).in("id", unread);
    fetchAll();
  }

  /* --- render states ------------------------------------------------------ */

  if (session === undefined) return <CenteredLoader text="Checking sign-in…" />;
  if (session === null) return <LoginScreen />;
  if (provisionError) return <NotProvisionedScreen email={session.user.email} />;
  if (!currentUser || loading || !data) return <CenteredLoader text="Loading transport diary…" />;

  const unreadCount = data.notifications.filter((n) => !n.read).length;
  const pendingCount = data.bookings.filter((b) => b.status === "pending").length;

  const NAV = [
    { id: "dashboard", label: "Dashboard", icon: Calendar, roles: ["coordinator", "care_staff", "management"] },
    { id: "new", label: "New booking", icon: Plus, roles: ["coordinator", "care_staff"] },
    { id: "approvals", label: "Approvals", icon: ClipboardList, roles: ["coordinator"], badge: pendingCount },
    { id: "bookings", label: "All bookings", icon: Search, roles: ["coordinator", "care_staff", "management"] },
    { id: "vehicles", label: "Vehicles", icon: Bus, roles: ["coordinator", "care_staff", "management"] },
    { id: "print", label: "Print schedule", icon: Printer, roles: ["coordinator", "care_staff", "management"] },
    { id: "reports", label: "Reports & audit", icon: BarChart3, roles: ["coordinator", "management"] },
  ].filter((n) => n.roles.includes(currentUser.role));

  return (
    <div className="flex h-full min-h-[700px] w-full bg-slate-50 text-slate-800">
      <style>{`
        @media print { .no-print { display: none !important; } }
      `}</style>

      <aside className={`no-print fixed z-30 inset-y-0 left-0 w-64 transform bg-slate-900 text-slate-100 transition-transform md:static md:translate-x-0 ${mobileNavOpen ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex items-center gap-2 border-b border-slate-800 px-5 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded bg-teal-600"><Bus size={18} /></div>
          <div>
            <p className="text-sm font-bold tracking-tight">Roadworthy</p>
            <p className="text-[11px] uppercase tracking-wide text-slate-400">Transport Diary</p>
          </div>
          <button className="ml-auto md:hidden" onClick={() => setMobileNavOpen(false)}><X size={18} /></button>
        </div>
        <nav className="flex flex-col gap-1 px-3 py-4">
          {NAV.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button key={item.id} onClick={() => { setTab(item.id); setMobileNavOpen(false); }}
                className={`flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition ${active ? "bg-teal-600 text-white" : "text-slate-300 hover:bg-slate-800 hover:text-white"}`}>
                <Icon size={16} />
                <span className="flex-1 text-left">{item.label}</span>
                {!!item.badge && <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-900">{item.badge}</span>}
              </button>
            );
          })}
        </nav>
        <div className="absolute bottom-0 left-0 right-0 flex flex-col gap-2 border-t border-slate-800 px-4 py-3">
          <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
            {online ? <Wifi size={12} className="text-teal-500" /> : <WifiOff size={12} className="text-rose-500" />}
            {online ? "Synced — every device sees the same diary" : "Connection issue — retrying"}
          </p>
          <button onClick={() => supabase.auth.signOut()} className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-white"><LogOut size={13} /> Sign out</button>
        </div>
      </aside>
      {mobileNavOpen && <div className="no-print fixed inset-0 z-20 bg-black/40 md:hidden" onClick={() => setMobileNavOpen(false)} />}

      <div className="flex min-h-0 flex-1 flex-col">
        <header className="no-print flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-3">
          <button className="md:hidden" onClick={() => setMobileNavOpen(true)}><ChevronRight size={20} /></button>
          <h1 className="text-sm font-bold uppercase tracking-wide text-slate-500">{NAV.find((n) => n.id === tab)?.label || "Dashboard"}</h1>
          <div className="ml-auto flex items-center gap-2">
            <div className="relative">
              <button onClick={() => { setNotifOpen((o) => !o); if (!notifOpen) markNotificationsRead(); }} className="relative rounded-full p-2 text-slate-500 hover:bg-slate-100">
                <Bell size={18} />
                {unreadCount > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-[10px] font-bold text-white">{unreadCount}</span>}
              </button>
              {notifOpen && (
                <div className="absolute right-0 z-40 mt-2 w-80 rounded-lg border border-slate-200 bg-white shadow-xl">
                  <div className="border-b border-slate-100 px-4 py-2 text-xs font-bold uppercase tracking-wide text-slate-400">Notifications</div>
                  <div className="max-h-80 overflow-y-auto">
                    {data.notifications.length === 0 && <p className="px-4 py-6 text-center text-xs text-slate-400">Nothing yet.</p>}
                    {data.notifications.slice(0, 20).map((n) => (
                      <div key={n.id} className="flex gap-2 border-b border-slate-50 px-4 py-2.5 text-xs last:border-0">
                        <span className={`mt-0.5 h-1.5 w-1.5 flex-shrink-0 rounded-full ${n.type === "emergency" ? "bg-red-500" : n.type === "approved" ? "bg-teal-500" : n.type === "declined" || n.type === "cancelled" ? "bg-rose-500" : n.type === "pending" ? "bg-amber-500" : "bg-slate-300"}`} />
                        <div><p className="text-slate-700">{n.message}</p><p className="mt-0.5 text-[10px] text-slate-400">{new Date(n.at).toLocaleString("en-GB")}</p></div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600">
              <UserCog size={14} /><span className="hidden sm:inline">{currentUser.name} ·</span> {ROLE_LABEL[currentUser.role]}
            </div>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          {tab === "dashboard" && <Dashboard data={data} onGoto={(t, d) => { setTab(t); if (d) setPrefillDate(d); }} />}
          {tab === "new" && (
            <NewBooking key={duplicateSource ? duplicateSource.id : "fresh"} data={data} currentUser={currentUser}
              conflictCheck={vehicleConflict}
              onCreate={async (payload) => { await createBooking(payload); setDuplicateSource(null); setTab("bookings"); }}
              prefillDate={prefillDate} duplicateSource={duplicateSource} />
          )}
          {tab === "approvals" && (
            <Approvals data={data} onApprove={(id) => updateBookingStatus(id, "approved")} onDecline={(id, note) => updateBookingStatus(id, "declined", note)}
              onEdit={(b) => { setEditingBooking(b); setTab("bookings"); }} />
          )}
          {tab === "bookings" && (
            <AllBookings data={data} currentUser={currentUser} editingBooking={editingBooking} setEditingBooking={setEditingBooking}
              conflictCheck={vehicleConflict}
              onApprove={(id) => updateBookingStatus(id, "approved")}
              onDecline={(id, note) => updateBookingStatus(id, "declined", note)}
              onCancel={(id, note) => updateBookingStatus(id, "cancelled", note)}
              onModify={(id, updates, note) => modifyBooking(id, updates, note)}
              onAddNote={(id, note) => addStaffNote(id, note)}
              onDuplicate={(b) => { setDuplicateSource(b); setTab("new"); }} />
          )}
          {tab === "vehicles" && <Vehicles data={data} currentUser={currentUser} onSetStatus={setVehicleStatus} />}
          {tab === "print" && <PrintSchedule data={data} />}
          {tab === "reports" && <Reports data={data} />}
        </main>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Auth screens                                                          */
/* ---------------------------------------------------------------------- */

function CenteredLoader({ text }) {
  return (
    <div className="flex h-full min-h-[600px] w-full items-center justify-center bg-slate-50">
      <div className="flex flex-col items-center gap-3 text-slate-500">
        <Loader2 className="h-8 w-8 animate-spin" />
        <p className="text-sm">{text}</p>
      </div>
    </div>
  );
}

function LoginScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setBusy(true); setError("");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) setError(error.message);
  }

  return (
    <div className="flex h-full min-h-[700px] w-full items-center justify-center bg-slate-900 p-4">
      <form onSubmit={handleSubmit} className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
        <div className="mb-5 flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded bg-teal-600"><Bus size={18} className="text-white" /></div>
          <div><p className="text-sm font-bold text-slate-800">Roadworthy</p><p className="text-[11px] uppercase tracking-wide text-slate-400">Transport Diary</p></div>
        </div>
        <Field label="Work email">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
        </Field>
        <div className="mt-3">
          <Field label="Password">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
          </Field>
        </div>
        {error && <p className="mt-3 flex items-center gap-1.5 rounded-md bg-rose-50 px-3 py-2 text-xs text-rose-700"><AlertTriangle size={13} /> {error}</p>}
        <button type="submit" disabled={busy} className="mt-4 flex w-full items-center justify-center gap-2 rounded-md bg-teal-600 py-2.5 text-sm font-bold text-white hover:bg-teal-700 disabled:opacity-50">
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Lock size={15} />} Sign in
        </button>
        <p className="mt-3 text-center text-xs text-slate-400">No account yet? Ask your Activity Coordinator to set one up.</p>
      </form>
    </div>
  );
}

function NotProvisionedScreen({ email }) {
  return (
    <div className="flex h-full min-h-[700px] w-full items-center justify-center bg-slate-50 p-4">
      <div className="max-w-sm rounded-2xl border border-amber-200 bg-white p-6 text-center shadow-sm">
        <ShieldAlert className="mx-auto mb-3 text-amber-500" size={28} />
        <h2 className="text-sm font-bold text-slate-800">Account not set up yet</h2>
        <p className="mt-2 text-sm text-slate-500">You're signed in as <span className="font-medium">{email}</span>, but there's no staff profile linked to this login. Ask whoever manages the diary to add a row for you in the <code className="rounded bg-slate-100 px-1">staff</code> table with this same email.</p>
        <button onClick={() => supabase.auth.signOut()} className="mt-4 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">Sign out</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Dashboard                                                              */
/* ---------------------------------------------------------------------- */

function Dashboard({ data, onGoto }) {
  const today = todayISO();
  const todaysBookings = data.bookings.filter((b) => b.date === today && b.status !== "cancelled" && b.status !== "declined").sort((a, b) => a.time.localeCompare(b.time));
  const pending = data.bookings.filter((b) => b.status === "pending");
  const availableNow = data.vehicles.filter((v) => v.status === "available");
  const next7 = Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() + i); return d.toISOString().slice(0, 10); });

  return (
    <div className="flex flex-col gap-6">
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wide text-slate-400">Dispatch board · right now</h2>
          <span className="font-mono text-xs text-slate-400">{new Date().toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" })}</span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {data.vehicles.map((v) => {
            const upcoming = data.bookings
              .filter((b) => b.vehicleId === v.id && (b.status === "approved" || b.status === "pending") && (b.date > today || (b.date === today && toMinutes(b.time) + b.duration >= toMinutes(nowTimeHM()))))
              .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))[0];
            const Icon = v.type === "Car" ? Car : Bus;
            const statusColor = v.status === "maintenance" ? "border-rose-300 bg-rose-50" : "border-teal-300 bg-teal-50";
            return (
              <div key={v.id} className={`rounded-xl border-2 p-4 ${statusColor}`}>
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2"><Icon size={20} className="text-slate-600" /><p className="text-sm font-bold text-slate-800">{v.name}</p></div>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${v.status === "maintenance" ? "bg-rose-600 text-white" : "bg-teal-600 text-white"}`}>{v.status === "maintenance" ? "In maintenance" : "Available"}</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">{v.capacity} seats · {v.wheelchairAccess ? "Wheelchair accessible" : "No wheelchair access"}</p>
                <div className="mt-3 border-t border-slate-200 pt-2 text-xs">
                  {v.status === "maintenance" ? <p className="text-rose-600">{v.maintenanceNote || "Unavailable for booking"}</p>
                    : upcoming ? <p className="text-slate-600"><span className="font-semibold">Next:</span> {upcoming.destination} · {fmtDate(upcoming.date)} {fmtTime(upcoming.time)}</p>
                    : <p className="text-slate-400">No upcoming bookings</p>}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard label="Today's trips" value={todaysBookings.length} icon={Calendar} onClick={() => onGoto("bookings")} />
        <StatCard label="Pending approval" value={pending.length} icon={ClipboardList} highlight={pending.length > 0} onClick={() => onGoto("approvals")} />
        <StatCard label="Vehicles available" value={`${availableNow.length}/${data.vehicles.length}`} icon={Bus} onClick={() => onGoto("vehicles")} />
        <StatCard label="Book a trip" value="New" icon={Plus} action onClick={() => onGoto("new")} />
      </section>

      <section>
        <h2 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Today · {fmtDate(today)}</h2>
        {todaysBookings.length === 0 ? <EmptyState text="No trips booked for today yet." /> : (
          <div className="flex flex-col gap-2">{todaysBookings.map((b) => <BookingRow key={b.id} b={b} data={data} />)}</div>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Next 7 days</h2>
        <div className="grid grid-cols-7 gap-2">
          {next7.map((d) => {
            const count = data.bookings.filter((b) => b.date === d && b.status !== "cancelled" && b.status !== "declined").length;
            const dObj = new Date(d + "T00:00:00");
            return (
              <button key={d} onClick={() => onGoto("bookings", d)} className="flex flex-col items-center gap-1 rounded-lg border border-slate-200 bg-white p-2 hover:border-teal-400 hover:bg-teal-50">
                <span className="text-[10px] uppercase text-slate-400">{dObj.toLocaleDateString("en-GB", { weekday: "short" })}</span>
                <span className="text-sm font-bold text-slate-700">{dObj.getDate()}</span>
                <span className={`rounded-full px-1.5 text-[10px] font-bold ${count > 0 ? "bg-teal-600 text-white" : "bg-slate-100 text-slate-400"}`}>{count}</span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function StatCard({ label, value, icon: Icon, highlight, action, onClick }) {
  return (
    <button onClick={onClick} className={`flex flex-col items-start gap-2 rounded-xl border p-4 text-left transition hover:shadow-sm ${action ? "border-teal-600 bg-teal-600 text-white" : highlight ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`}>
      <Icon size={18} className={action ? "text-white" : highlight ? "text-amber-600" : "text-slate-400"} />
      <p className={`text-2xl font-bold ${action ? "text-white" : "text-slate-800"}`}>{value}</p>
      <p className={`text-xs font-medium ${action ? "text-teal-50" : "text-slate-500"}`}>{label}</p>
    </button>
  );
}
function EmptyState({ text }) { return <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-400">{text}</div>; }

/* ---------------------------------------------------------------------- */
/*  Booking row                                                           */
/* ---------------------------------------------------------------------- */

function BookingRow({ b, data, onClick, right }) {
  const s = STATUS_STYLE[b.status];
  const vehicle = data.vehicles.find((v) => v.id === b.vehicleId);
  const passengers = b.passengers.map((id) => data.serviceUsers.find((su) => su.id === id)?.name).filter(Boolean);
  const caregiver = b.caregiverId ? data.staff.find((s2) => s2.id === b.caregiverId)?.name : null;
  return (
    <div onClick={onClick} className={`flex flex-col gap-2 rounded-lg border border-l-4 bg-white p-3 sm:flex-row sm:items-center ${s.bar} ${onClick ? "cursor-pointer hover:bg-slate-50" : ""}`}>
      <div className="flex w-24 flex-shrink-0 flex-col font-mono text-xs text-slate-500">
        <span className="font-bold text-slate-700">{fmtTime(b.time)}</span><span>{b.duration} min</span>
      </div>
      <div className="flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-semibold text-slate-800">{b.destination}</p>
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${s.badge}`}>{s.label}</span>
          {b.emergency && <span className="flex items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white"><Siren size={10} /> Emergency</span>}
        </div>
        <p className="mt-0.5 text-xs text-slate-500">{b.purpose} · {passengers.join(", ") || "No passengers listed"}</p>
        <p className="mt-0.5 text-xs text-slate-400">{vehicle?.name || "Vehicle removed"} {caregiver ? `· Caregiver: ${caregiver}` : ""}</p>
      </div>
      {right}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  New booking form                                                      */
/* ---------------------------------------------------------------------- */

function NewBooking({ data, currentUser, conflictCheck, onCreate, prefillDate, duplicateSource }) {
  const src = duplicateSource;
  const [date, setDate] = useState(src?.date || prefillDate || todayISO());
  const [time, setTime] = useState(src?.time || "09:00");
  const [duration, setDuration] = useState(src?.duration || 60);
  const [destination, setDestination] = useState(src?.destination || "");
  const [purpose, setPurpose] = useState(src?.purpose || PURPOSES[0]);
  const [purposeOther, setPurposeOther] = useState("");
  const [vehicleId, setVehicleId] = useState(src?.vehicleId || "");
  const [passengers, setPassengers] = useState(src?.passengers || []);
  const [caregiverId, setCaregiverId] = useState(src?.caregiverId || "");
  const [notes, setNotes] = useState("");
  const [emergency, setEmergency] = useState(false);
  const [riskChecklist, setRiskChecklist] = useState({});
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const selectedPassengers = data.serviceUsers.filter((su) => passengers.includes(su.id));
  const needsCaregiver = selectedPassengers.some((su) => su.mobilityNeeds || su.behaviouralNeeds || su.medicalNeeds);
  const needsWheelchair = selectedPassengers.some((su) => su.wheelchairUser);
  const riskItems = [];
  if (selectedPassengers.some((su) => su.mobilityNeeds)) riskItems.push({ key: "mobility", label: "Mobility equipment packed and wheelchair/frame secured" });
  if (selectedPassengers.some((su) => su.behaviouralNeeds)) riskItems.push({ key: "behavioural", label: "Behavioural support plan reviewed with escorting staff" });
  if (selectedPassengers.some((su) => su.medicalNeeds)) riskItems.push({ key: "medical", label: "Medication and medical needs arrangements confirmed" });
  if (needsWheelchair) riskItems.push({ key: "wheelchair_vehicle", label: "Confirmed vehicle has an available wheelchair bay" });

  const vehicle = data.vehicles.find((v) => v.id === vehicleId);
  const capacityUsed = passengers.length + (caregiverId ? 1 : 0);
  const overCapacity = vehicle && capacityUsed > vehicle.capacity;
  const wheelchairMismatch = vehicle && needsWheelchair && !vehicle.wheelchairAccess;
  const conflict = vehicle ? conflictCheck(vehicleId, date, time, duration, null) : null;
  const availableVehicles = data.vehicles.filter((v) => v.status !== "maintenance");

  function togglePassenger(id) { setPassengers((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])); }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    if (!destination.trim()) return setError("Enter a destination.");
    if (!vehicleId) return setError("Select a vehicle.");
    if (passengers.length === 0) return setError("Add at least one service user.");
    if (overCapacity) return setError(`This vehicle only seats ${vehicle.capacity}. Reduce passengers or pick a bigger vehicle.`);
    if (wheelchairMismatch) return setError("A passenger needs wheelchair access — this vehicle doesn't have a bay.");
    if (conflict && !emergency) return setError(`This vehicle is already booked for "${conflict.destination}" around this time. Choose another vehicle, time, or use the emergency override.`);
    if (needsCaregiver && !caregiverId) return setError("At least one passenger needs support — assign a caregiver before booking.");
    if (riskItems.length > 0 && riskItems.some((r) => !riskChecklist[r.key]) && !emergency) return setError("Complete the risk-assessment checklist before booking.");

    setSubmitting(true);
    await onCreate({
      date, time, duration, destination: destination.trim(),
      purpose: purpose === "Other" ? (purposeOther.trim() || "Other") : purpose,
      vehicleId, passengers, caregiverId: caregiverId || null, notes: notes.trim(),
      riskChecklist, emergency,
    });
    setSubmitting(false);
  }

  return (
    <form onSubmit={handleSubmit} className="mx-auto flex max-w-2xl flex-col gap-5 pb-10">
      {duplicateSource && (
        <div className="flex items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-700">
          <Copy size={14} /> Repeating booking from {fmtDate(duplicateSource.date)} — adjust the date and details below.
        </div>
      )}
      <div className="grid grid-cols-2 gap-4">
        <Field label="Date"><input type="date" value={date} min={todayISO()} onChange={(e) => setDate(e.target.value)} required className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></Field>
        <Field label="Pick-up time"><input type="time" value={time} onChange={(e) => setTime(e.target.value)} required className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></Field>
      </div>
      <Field label="Estimated duration">
        <div className="flex flex-wrap gap-2">
          {DURATIONS.map((d) => (
            <button type="button" key={d} onClick={() => setDuration(d)} className={`rounded-full border px-3 py-1 text-xs font-medium ${duration === d ? "border-teal-600 bg-teal-600 text-white" : "border-slate-300 text-slate-600 hover:bg-slate-50"}`}>
              {d < 60 ? `${d} min` : `${d / 60} hr${d > 60 ? "s" : ""}`}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Destination"><input value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="e.g. Meadowfield Pharmacy" required className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></Field>
      <Field label="Purpose of travel">
        <select value={purpose} onChange={(e) => setPurpose(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm">{PURPOSES.map((p) => <option key={p}>{p}</option>)}</select>
        {purpose === "Other" && <input value={purposeOther} onChange={(e) => setPurposeOther(e.target.value)} placeholder="Describe the purpose" className="mt-2 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />}
      </Field>
      <Field label="Service users travelling">
        <div className="flex flex-col gap-1.5 rounded-md border border-slate-200 p-2">
          {data.serviceUsers.map((su) => (
            <label key={su.id} className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm ${passengers.includes(su.id) ? "bg-teal-50" : ""}`}>
              <input type="checkbox" checked={passengers.includes(su.id)} onChange={() => togglePassenger(su.id)} className="h-4 w-4 accent-teal-600" />
              <span className="flex-1">{su.name}</span>
              <span className="flex gap-1">
                {su.wheelchairUser && <Badge color="sky">Wheelchair</Badge>}
                {su.mobilityNeeds && <Badge color="amber">Mobility</Badge>}
                {su.behaviouralNeeds && <Badge color="violet">Behavioural</Badge>}
                {su.medicalNeeds && <Badge color="rose">Medical</Badge>}
              </span>
            </label>
          ))}
        </div>
      </Field>
      {needsCaregiver && (
        <Field label="Caregiver (required — a passenger needs support)">
          <select value={caregiverId} onChange={(e) => setCaregiverId(e.target.value)} required className="w-full rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm">
            <option value="">Select a caregiver…</option>
            {data.staff.filter((s) => s.role !== "management").map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Vehicle">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {availableVehicles.map((v) => {
            const isConflict = conflictCheck(v.id, date, time, duration, null);
            const willOverCap = passengers.length + (caregiverId ? 1 : 0) > v.capacity;
            const Icon = v.type === "Car" ? Car : Bus;
            return (
              <button type="button" key={v.id} onClick={() => setVehicleId(v.id)} className={`flex flex-col items-start gap-1 rounded-lg border-2 p-3 text-left text-xs ${vehicleId === v.id ? "border-teal-600 bg-teal-50" : "border-slate-200 hover:border-slate-300"}`}>
                <div className="flex w-full items-center gap-1.5"><Icon size={14} /> <span className="font-semibold text-slate-700">{v.name}</span></div>
                <span className="text-slate-500">{v.capacity} seats · {v.wheelchairAccess ? "Wheelchair OK" : "No wheelchair bay"}</span>
                {isConflict && <span className="mt-1 flex items-center gap-1 font-semibold text-rose-600"><AlertTriangle size={11} /> Already booked then</span>}
                {willOverCap && <span className="mt-1 flex items-center gap-1 font-semibold text-amber-600"><AlertTriangle size={11} /> Over capacity</span>}
              </button>
            );
          })}
        </div>
      </Field>
      {riskItems.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
          <p className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-amber-700"><ShieldAlert size={14} /> Risk-assessment checklist</p>
          <div className="flex flex-col gap-1.5">
            {riskItems.map((r) => (
              <label key={r.key} className="flex items-start gap-2 text-sm text-amber-900">
                <input type="checkbox" checked={!!riskChecklist[r.key]} onChange={(e) => setRiskChecklist((c) => ({ ...c, [r.key]: e.target.checked }))} className="mt-0.5 h-4 w-4 accent-amber-600" />
                {r.label}
              </label>
            ))}
          </div>
        </div>
      )}
      <Field label="Notes for staff (optional)"><textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="e.g. bring wheelchair, carry medication, weather concerns" className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></Field>
      <label className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
        <input type="checkbox" checked={emergency} onChange={(e) => setEmergency(e.target.checked)} className="mt-0.5 h-4 w-4 accent-red-600" />
        <span><span className="flex items-center gap-1 font-bold"><Siren size={14} /> Emergency override</span>For urgent hospital visits only. Skips the approval queue and books immediately — the Activity Coordinator is still notified and the booking stays fully logged.</span>
      </label>
      {error && <p className="flex items-center gap-2 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700"><AlertTriangle size={14} /> {error}</p>}
      <button type="submit" disabled={submitting} className="flex items-center justify-center gap-2 rounded-md bg-teal-600 py-2.5 text-sm font-bold text-white hover:bg-teal-700 disabled:opacity-60">
        {submitting && <Loader2 size={15} className="animate-spin" />} {emergency ? "Book now (emergency override)" : "Submit for approval"}
      </button>
      <p className="text-xs text-slate-400">Booked by {currentUser.name} · {ROLE_LABEL[currentUser.role]}</p>
    </form>
  );
}

function Field({ label, children }) { return (<div><label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-500">{label}</label>{children}</div>); }
function Badge({ color, children }) {
  const map = { sky: "bg-sky-100 text-sky-700", amber: "bg-amber-100 text-amber-700", violet: "bg-violet-100 text-violet-700", rose: "bg-rose-100 text-rose-700" };
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${map[color]}`}>{children}</span>;
}

/* ---------------------------------------------------------------------- */
/*  Approvals queue                                                       */
/* ---------------------------------------------------------------------- */

function Approvals({ data, onApprove, onDecline, onEdit }) {
  const pending = data.bookings.filter((b) => b.status === "pending").sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const [declining, setDeclining] = useState(null);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3 pb-10">
      {pending.length === 0 ? <EmptyState text="No bookings waiting for approval." /> : pending.map((b) => (
        <BookingRow key={b.id} b={b} data={data} right={
          <div className="flex flex-shrink-0 gap-2">
            <button onClick={() => onApprove(b.id)} className="flex items-center gap-1 rounded-md bg-teal-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-700"><CheckCircle2 size={14} /> Approve</button>
            <button onClick={() => onEdit(b)} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50">Modify</button>
            <button onClick={() => setDeclining(b.id)} className="flex items-center gap-1 rounded-md border border-rose-300 px-3 py-1.5 text-xs font-bold text-rose-600 hover:bg-rose-50"><XCircle size={14} /> Decline</button>
          </div>
        } />
      ))}
      {declining && (
        <ReasonModal title="Decline booking" placeholder="Reason for declining (visible to the requesting staff member)" confirmLabel="Decline booking" confirmClass="bg-rose-600 hover:bg-rose-700"
          onClose={() => setDeclining(null)} onConfirm={(text) => { onDecline(declining, text); setDeclining(null); }} />
      )}
    </div>
  );
}

function ReasonModal({ title, placeholder, confirmLabel, confirmClass, onClose, onConfirm }) {
  const [text, setText] = useState("");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-2xl">
        <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-bold text-slate-700">{title}</h3><button onClick={onClose}><X size={18} className="text-slate-400" /></button></div>
        <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder={placeholder} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
        <div className="mt-3 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-500 hover:bg-slate-50">Cancel</button>
          <button onClick={() => onConfirm(text)} className={`rounded-md px-3 py-1.5 text-sm font-bold text-white ${confirmClass}`}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  All bookings / search / detail-modify                                 */
/* ---------------------------------------------------------------------- */

function AllBookings({ data, currentUser, conflictCheck, onApprove, onDecline, onCancel, onModify, onAddNote, onDuplicate }) {
  const [q, setQ] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [vehicleFilter, setVehicleFilter] = useState("");
  const [purposeFilter, setPurposeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [detail, setDetail] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const isCoordinator = currentUser.role === "coordinator";

  const filtered = useMemo(() => {
    return data.bookings.filter((b) => {
      if (dateFilter && b.date !== dateFilter) return false;
      if (vehicleFilter && b.vehicleId !== vehicleFilter) return false;
      if (purposeFilter && b.purpose !== purposeFilter) return false;
      if (statusFilter && b.status !== statusFilter) return false;
      if (q) {
        const passengerNames = b.passengers.map((id) => data.serviceUsers.find((s) => s.id === id)?.name || "").join(" ");
        const hay = `${b.destination} ${passengerNames} ${b.purpose}`.toLowerCase();
        if (!hay.includes(q.toLowerCase())) return false;
      }
      return true;
    }).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  }, [data, q, dateFilter, vehicleFilter, purposeFilter, statusFilter]);

  return (
    <div className="flex flex-col gap-4 pb-10">
      <div className="flex flex-wrap gap-2 rounded-lg border border-slate-200 bg-white p-3">
        <div className="relative min-w-[180px] flex-1">
          <Search size={14} className="absolute left-2.5 top-2.5 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search service user, destination, purpose…" className="w-full rounded-md border border-slate-300 py-2 pl-8 pr-3 text-sm" />
        </div>
        <input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="rounded-md border border-slate-300 px-2 py-2 text-sm" />
        <select value={vehicleFilter} onChange={(e) => setVehicleFilter(e.target.value)} className="rounded-md border border-slate-300 px-2 py-2 text-sm"><option value="">All vehicles</option>{data.vehicles.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
        <select value={purposeFilter} onChange={(e) => setPurposeFilter(e.target.value)} className="rounded-md border border-slate-300 px-2 py-2 text-sm"><option value="">All purposes</option>{PURPOSES.map((p) => <option key={p}>{p}</option>)}</select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-md border border-slate-300 px-2 py-2 text-sm"><option value="">All statuses</option>{Object.keys(STATUS_STYLE).map((s) => <option key={s} value={s}>{STATUS_STYLE[s].label}</option>)}</select>
        {(q || dateFilter || vehicleFilter || purposeFilter || statusFilter) && (
          <button onClick={() => { setQ(""); setDateFilter(""); setVehicleFilter(""); setPurposeFilter(""); setStatusFilter(""); }} className="rounded-md px-2 text-xs font-medium text-slate-400 hover:text-slate-600">Clear</button>
        )}
      </div>
      <p className="text-xs text-slate-400">{filtered.length} booking{filtered.length !== 1 ? "s" : ""}</p>
      <div className="flex flex-col gap-2">
        {filtered.length === 0 && <EmptyState text="No bookings match your search." />}
        {filtered.map((b) => (
          <BookingRow key={b.id} b={b} data={data} onClick={() => setDetail(b)} right={
            <div className="flex flex-shrink-0 flex-wrap gap-1.5">
              {isCoordinator && b.status === "pending" && <IconBtn onClick={(e) => { e.stopPropagation(); onApprove(b.id); }} icon={CheckCircle2} label="Approve" cls="text-teal-600 hover:bg-teal-50" />}
              {(b.status === "pending" || b.status === "approved") && <IconBtn onClick={(e) => { e.stopPropagation(); setCancelling(b.id); }} icon={Trash2} label="Cancel" cls="text-rose-500 hover:bg-rose-50" />}
              <IconBtn onClick={(e) => { e.stopPropagation(); onDuplicate(b); }} icon={Copy} label="Repeat" cls="text-slate-500 hover:bg-slate-100" />
            </div>
          } />
        ))}
      </div>
      {detail && (
        <BookingDetail b={detail} data={data} currentUser={currentUser} isCoordinator={isCoordinator} conflictCheck={conflictCheck}
          onClose={() => setDetail(null)}
          onApprove={() => { onApprove(detail.id); setDetail(null); }}
          onDecline={(note) => { onDecline(detail.id, note); setDetail(null); }}
          onCancel={(note) => { onCancel(detail.id, note); setDetail(null); }}
          onModify={(updates, note) => { onModify(detail.id, updates, note); setDetail({ ...detail, ...updates }); }}
          onAddNote={(note) => { onAddNote(detail.id, note); setDetail({ ...detail, staffNotes: [...(detail.staffNotes || []), { text: note, by: currentUser.name, at: new Date().toISOString() }] }); }} />
      )}
      {cancelling && (
        <ReasonModal title="Cancel booking" placeholder="Reason for cancelling (e.g. service user unfit to travel)" confirmLabel="Confirm cancellation" confirmClass="bg-rose-600 hover:bg-rose-700"
          onClose={() => setCancelling(null)} onConfirm={(text) => { onCancel(cancelling, text); setCancelling(null); }} />
      )}
    </div>
  );
}

function IconBtn({ onClick, icon: Icon, label, cls }) {
  return <button onClick={onClick} title={label} className={`flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-semibold ${cls}`}><Icon size={13} /> <span className="hidden sm:inline">{label}</span></button>;
}

function BookingDetail({ b, data, currentUser, isCoordinator, conflictCheck, onClose, onApprove, onDecline, onCancel, onModify, onAddNote }) {
  const [mode, setMode] = useState("view");
  const [vehicleId, setVehicleId] = useState(b.vehicleId);
  const [date, setDate] = useState(b.date);
  const [time, setTime] = useState(b.time);
  const [duration, setDuration] = useState(b.duration);
  const [note, setNote] = useState("");
  const [declineReason, setDeclineReason] = useState(null);
  const [cancelReason, setCancelReason] = useState(null);

  const s = STATUS_STYLE[b.status];
  const vehicle = data.vehicles.find((v) => v.id === b.vehicleId);
  const passengers = data.serviceUsers.filter((su) => b.passengers.includes(su.id));
  const caregiver = b.caregiverId ? data.staff.find((s2) => s2.id === b.caregiverId) : null;
  const conflict = mode === "edit" ? conflictCheck(vehicleId, date, time, duration, b.id) : null;

  function saveEdits() {
    const updates = { vehicleId, date, time, duration };
    const changed = Object.keys(updates).filter((k) => updates[k] !== b[k]);
    if (changed.length === 0) { setMode("view"); return; }
    onModify(updates, `Coordinator updated: ${changed.join(", ")}`);
    setMode("view");
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl sm:rounded-2xl">
        <div className="mb-3 flex items-start justify-between">
          <div>
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${s.badge}`}>{s.label}</span>
            {b.emergency && <span className="ml-1.5 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">Emergency</span>}
            <h3 className="mt-1.5 text-lg font-bold text-slate-800">{b.destination}</h3>
          </div>
          <button onClick={onClose}><X size={20} className="text-slate-400" /></button>
        </div>
        {mode === "view" ? (
          <div className="flex flex-col gap-3 text-sm">
            <DetailRow label="When" value={`${fmtDate(b.date)} · ${fmtTime(b.time)} (${b.duration} min)`} />
            <DetailRow label="Purpose" value={b.purpose} />
            <DetailRow label="Vehicle" value={vehicle ? `${vehicle.name} (${vehicle.capacity} seats)` : "Not assigned"} />
            <DetailRow label="Passengers" value={passengers.map((p) => p.name).join(", ") || "—"} />
            <DetailRow label="Caregiver" value={caregiver ? caregiver.name : "Not required"} />
            <DetailRow label="Notes" value={b.notes || "—"} />
            {b.staffNotes && b.staffNotes.length > 0 && (
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Staff notes</p>
                <div className="mt-1 flex flex-col gap-1">
                  {b.staffNotes.map((n, i) => <div key={i} className="rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800">"{n.text}" — {n.by}, {new Date(n.at).toLocaleString("en-GB")}</div>)}
                </div>
              </div>
            )}
            <DetailRow label="Created by" value={`${b.createdBy} · ${new Date(b.createdAt).toLocaleString("en-GB")}`} />
            {b.approvedBy && <DetailRow label="Approved by" value={`${b.approvedBy} · ${b.approvedAt ? new Date(b.approvedAt).toLocaleString("en-GB") : ""}`} />}
            <div>
              <p className="mb-1 text-xs font-bold uppercase tracking-wide text-slate-400">History</p>
              <div className="flex flex-col gap-1 border-l-2 border-slate-100 pl-3">
                {b.history.map((h, i) => <p key={i} className="text-xs text-slate-500"><span className="font-semibold text-slate-600">{h.action}</span> — {h.by}, {new Date(h.at).toLocaleString("en-GB")}{h.detail ? ` (${h.detail})` : ""}</p>)}
              </div>
            </div>
            {isCoordinator && (
              <div className="mt-2 flex flex-col gap-2 border-t border-slate-100 pt-3">
                <div className="flex gap-2">
                  <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note for staff (e.g. bring wheelchair)" className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-xs" />
                  <button onClick={() => { if (note.trim()) { onAddNote(note.trim()); setNote(""); } }} className="rounded-md bg-slate-800 px-3 py-2 text-xs font-bold text-white">Add note</button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {b.status === "pending" && <button onClick={onApprove} className="flex items-center gap-1 rounded-md bg-teal-600 px-3 py-1.5 text-xs font-bold text-white"><CheckCircle2 size={13} /> Approve</button>}
                  {(b.status === "pending" || b.status === "approved") && <button onClick={() => setMode("edit")} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600">Reassign / reschedule</button>}
                  {b.status === "pending" && <button onClick={() => setDeclineReason(true)} className="rounded-md border border-rose-300 px-3 py-1.5 text-xs font-bold text-rose-600">Decline</button>}
                  {(b.status === "pending" || b.status === "approved") && <button onClick={() => setCancelReason(true)} className="rounded-md border border-rose-300 px-3 py-1.5 text-xs font-bold text-rose-600">Cancel — unfit to travel / other</button>}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></Field>
              <Field label="Time"><input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></Field>
            </div>
            <Field label="Duration (min)"><input type="number" value={duration} min={15} step={15} onChange={(e) => setDuration(Number(e.target.value))} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></Field>
            <Field label="Vehicle">
              <select value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm">
                {data.vehicles.map((v) => <option key={v.id} value={v.id}>{v.name} ({v.capacity} seats){v.status === "maintenance" ? " — in maintenance" : ""}</option>)}
              </select>
            </Field>
            {conflict && <p className="flex items-center gap-1.5 rounded-md bg-rose-50 px-3 py-2 text-xs text-rose-700"><AlertTriangle size={13} /> Conflicts with "{conflict.destination}" on this vehicle around this time.</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setMode("view")} className="rounded-md px-3 py-1.5 text-sm text-slate-500">Cancel</button>
              <button onClick={saveEdits} disabled={!!conflict} className="rounded-md bg-teal-600 px-4 py-1.5 text-sm font-bold text-white disabled:opacity-40">Save changes</button>
            </div>
          </div>
        )}
      </div>
      {declineReason && <ReasonModal title="Decline booking" placeholder="Reason for declining" confirmLabel="Decline" confirmClass="bg-rose-600 hover:bg-rose-700" onClose={() => setDeclineReason(null)} onConfirm={(text) => onDecline(text)} />}
      {cancelReason && <ReasonModal title="Cancel booking" placeholder="Reason for cancelling" confirmLabel="Confirm cancellation" confirmClass="bg-rose-600 hover:bg-rose-700" onClose={() => setCancelReason(null)} onConfirm={(text) => onCancel(text)} />}
    </div>
  );
}

function DetailRow({ label, value }) { return (<div><p className="text-xs font-bold uppercase tracking-wide text-slate-400">{label}</p><p className="text-slate-700">{value}</p></div>); }

/* ---------------------------------------------------------------------- */
/*  Vehicles                                                               */
/* ---------------------------------------------------------------------- */

function Vehicles({ data, currentUser, onSetStatus }) {
  const [maintaining, setMaintaining] = useState(null);
  const isCoordinator = currentUser.role === "coordinator";
  const today = todayISO();
  return (
    <div className="flex flex-col gap-4 pb-10">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {data.vehicles.map((v) => {
          const Icon = v.type === "Car" ? Car : Bus;
          const upcoming = data.bookings.filter((b) => b.vehicleId === v.id && b.date >= today && (b.status === "approved" || b.status === "pending")).length;
          return (
            <div key={v.id} className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-2">
                <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${v.status === "maintenance" ? "bg-rose-100 text-rose-600" : "bg-teal-100 text-teal-600"}`}><Icon size={18} /></div>
                <div><p className="text-sm font-bold text-slate-800">{v.name}</p><p className="text-xs text-slate-400">{v.type}</p></div>
              </div>
              <div className="flex flex-col gap-1 text-xs text-slate-500">
                <p>Capacity: <span className="font-semibold text-slate-700">{v.capacity} seats</span></p>
                <p>Wheelchair access: <span className="font-semibold text-slate-700">{v.wheelchairAccess ? "Yes" : "No"}</span></p>
                <p>Seat type: <span className="font-semibold text-slate-700">{v.seatType}</span></p>
                <p>Upcoming bookings: <span className="font-semibold text-slate-700">{upcoming}</span></p>
              </div>
              <span className={`w-fit rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${v.status === "maintenance" ? "bg-rose-100 text-rose-700" : "bg-teal-100 text-teal-700"}`}>{v.status === "maintenance" ? "In maintenance" : "Available"}</span>
              {v.status === "maintenance" && v.maintenanceNote && <p className="text-xs italic text-rose-500">"{v.maintenanceNote}"</p>}
              {isCoordinator && (
                v.status === "maintenance"
                  ? <button onClick={() => onSetStatus(v.id, "available")} className="mt-1 rounded-md bg-teal-600 py-1.5 text-xs font-bold text-white">Return to service</button>
                  : <button onClick={() => setMaintaining(v.id)} className="mt-1 flex items-center justify-center gap-1.5 rounded-md border border-rose-300 py-1.5 text-xs font-bold text-rose-600 hover:bg-rose-50"><Wrench size={13} /> Put into maintenance</button>
              )}
            </div>
          );
        })}
      </div>
      {maintaining && (
        <ReasonModal title="Put vehicle into maintenance" placeholder="Reason (e.g. MOT due, mechanical fault)" confirmLabel="Confirm — remove from booking" confirmClass="bg-rose-600 hover:bg-rose-700"
          onClose={() => setMaintaining(null)} onConfirm={(text) => { onSetStatus(maintaining, "maintenance", text || "Temporarily unavailable"); setMaintaining(null); }} />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Print schedule                                                        */
/* ---------------------------------------------------------------------- */

function PrintSchedule({ data }) {
  const [date, setDate] = useState(todayISO());
  const list = data.bookings.filter((b) => b.date === date && b.status !== "cancelled" && b.status !== "declined").sort((a, b) => a.time.localeCompare(b.time));
  return (
    <div className="mx-auto max-w-3xl pb-10">
      <div className="no-print mb-4 flex items-center gap-3">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2 text-sm" />
        <button onClick={() => window.print()} className="flex items-center gap-2 rounded-md bg-slate-800 px-4 py-2 text-sm font-bold text-white hover:bg-slate-700"><Printer size={15} /> Print schedule</button>
        <p className="text-xs text-slate-400">{list.length} trip{list.length !== 1 ? "s" : ""} scheduled</p>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-bold text-slate-800">Daily Transport Schedule</h2>
        <p className="mb-4 text-sm text-slate-500">{fmtDate(date)}</p>
        {list.length === 0 ? <p className="text-sm text-slate-400">No trips scheduled.</p> : (
          <table className="w-full border-collapse text-sm">
            <thead><tr className="border-b-2 border-slate-800 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2 pr-2">Time</th><th className="py-2 pr-2">Vehicle</th><th className="py-2 pr-2">Destination / purpose</th><th className="py-2 pr-2">Service users</th><th className="py-2 pr-2">Caregiver</th><th className="py-2">Notes</th>
            </tr></thead>
            <tbody>
              {list.map((b) => {
                const vehicle = data.vehicles.find((v) => v.id === b.vehicleId);
                const passengers = data.serviceUsers.filter((su) => b.passengers.includes(su.id));
                const caregiver = b.caregiverId ? data.staff.find((s) => s.id === b.caregiverId) : null;
                return (
                  <tr key={b.id} className="border-b border-slate-200 align-top">
                    <td className="py-2 pr-2 font-mono">{fmtTime(b.time)}<br /><span className="text-xs text-slate-400">{b.duration}m</span></td>
                    <td className="py-2 pr-2">{vehicle?.name || "—"}</td>
                    <td className="py-2 pr-2">{b.destination}<br /><span className="text-xs text-slate-400">{b.purpose}{b.emergency ? " · EMERGENCY" : ""}</span></td>
                    <td className="py-2 pr-2">{passengers.map((p) => p.name).join(", ") || "—"}</td>
                    <td className="py-2 pr-2">{caregiver?.name || "—"}</td>
                    <td className="py-2 text-xs">{[b.notes, ...(b.staffNotes || []).map((n) => n.text)].filter(Boolean).join("; ") || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Reports & audit                                                       */
/* ---------------------------------------------------------------------- */

function Reports({ data }) {
  const [auditQuery, setAuditQuery] = useState("");
  const total = data.bookings.length;
  const approved = data.bookings.filter((b) => b.status === "approved").length;
  const declined = data.bookings.filter((b) => b.status === "declined").length;
  const cancelled = data.bookings.filter((b) => b.status === "cancelled").length;
  const emergency = data.bookings.filter((b) => b.emergency).length;

  const byPurpose = useMemo(() => {
    const m = {}; data.bookings.forEach((b) => { m[b.purpose] = (m[b.purpose] || 0) + 1; });
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  }, [data]);
  const byVehicle = useMemo(() => data.vehicles.map((v) => ({ name: v.name, count: data.bookings.filter((b) => b.vehicleId === v.id && b.status !== "declined" && b.status !== "cancelled").length })), [data]);
  const auditFiltered = data.auditLog.filter((a) => (a.action + a.detail + a.by).toLowerCase().includes(auditQuery.toLowerCase()));
  const maxVehicleCount = Math.max(1, ...byVehicle.map((v) => v.count));
  const maxPurposeCount = Math.max(1, ...byPurpose.map(([, c]) => c));

  return (
    <div className="flex flex-col gap-6 pb-10">
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <MiniStat label="Total bookings" value={total} />
        <MiniStat label="Approved" value={approved} tone="teal" />
        <MiniStat label="Declined" value={declined} tone="rose" />
        <MiniStat label="Cancelled" value={cancelled} tone="slate" />
        <MiniStat label="Emergency overrides" value={emergency} tone="red" />
      </section>
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-400">Vehicle utilisation</h3>
          <div className="flex flex-col gap-2">
            {byVehicle.map((v) => (
              <div key={v.name}>
                <div className="mb-0.5 flex justify-between text-xs"><span className="text-slate-600">{v.name}</span><span className="font-bold text-slate-700">{v.count}</span></div>
                <div className="h-2 w-full rounded-full bg-slate-100"><div className="h-2 rounded-full bg-teal-600" style={{ width: `${(v.count / maxVehicleCount) * 100}%` }} /></div>
              </div>
            ))}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-400">Bookings by purpose</h3>
          <div className="flex flex-col gap-2">
            {byPurpose.length === 0 && <p className="text-xs text-slate-400">No data yet.</p>}
            {byPurpose.map(([p, c]) => (
              <div key={p}>
                <div className="mb-0.5 flex justify-between text-xs"><span className="text-slate-600">{p}</span><span className="font-bold text-slate-700">{c}</span></div>
                <div className="h-2 w-full rounded-full bg-slate-100"><div className="h-2 rounded-full bg-sky-500" style={{ width: `${(c / maxPurposeCount) * 100}%` }} /></div>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wide text-slate-400">CQC audit trail</h3>
          <div className="relative"><Search size={13} className="absolute left-2.5 top-2.5 text-slate-400" /><input value={auditQuery} onChange={(e) => setAuditQuery(e.target.value)} placeholder="Filter audit log…" className="rounded-md border border-slate-300 py-1.5 pl-7 pr-2 text-xs" /></div>
        </div>
        <div className="max-h-96 overflow-y-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50"><tr className="text-slate-400"><th className="px-3 py-2 font-semibold">When</th><th className="px-3 py-2 font-semibold">By</th><th className="px-3 py-2 font-semibold">Action</th><th className="px-3 py-2 font-semibold">Detail</th></tr></thead>
            <tbody>
              {auditFiltered.map((a) => (
                <tr key={a.id} className="border-t border-slate-100">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-400">{new Date(a.at).toLocaleString("en-GB")}</td>
                  <td className="px-3 py-2 text-slate-600">{a.by}</td>
                  <td className="px-3 py-2 font-semibold text-slate-700">{a.action}</td>
                  <td className="px-3 py-2 text-slate-500">{a.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {auditFiltered.length === 0 && <p className="px-3 py-6 text-center text-xs text-slate-400">No matching audit entries.</p>}
        </div>
      </section>
      <p className="flex items-center gap-1.5 text-xs text-slate-400"><Info size={13} /> Every booking, approval, decline, modification and cancellation is timestamped and attributed automatically for compliance review.</p>
    </div>
  );
}

function MiniStat({ label, value, tone = "slate" }) {
  const toneMap = { teal: "text-teal-600", rose: "text-rose-600", slate: "text-slate-600", red: "text-red-600" };
  return (<div className="rounded-xl border border-slate-200 bg-white p-3"><p className={`text-2xl font-bold ${toneMap[tone]}`}>{value}</p><p className="text-xs text-slate-400">{label}</p></div>);
}
